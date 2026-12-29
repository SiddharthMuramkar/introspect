import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DataModel, type ComponentContext } from '@a2ui/web_core/v1_0';
import { describe, expect, it } from 'vitest';
import { WidgetCallbacksContext, type WidgetCallbacksValue } from '@/components/a2ui/widgets/shared';
import { ChangeAFactView } from '@/components/a2ui/widgets/labs/ChangeAFactView';
import { RpcValidationError } from '@/lib/a2ui/rpc-handlers';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import { openLab, summarizeLabForTutor } from '@/lib/labs/engine';
import type { LabPlayer } from '@/lib/labs/shared/form';
import {
  cleanChangeAFactDraft,
  findBestAnswer,
} from '@/lib/labs/what-if-lab/change-a-fact/evaluate';
import { changeAFactForm } from '@/lib/labs/what-if-lab/change-a-fact/server';
import type { ChangeAFactLab } from '@/lib/labs/what-if-lab/change-a-fact/schema';
import { summarizeChangeAFactForTutor } from '@/lib/labs/what-if-lab/change-a-fact/tutor-summary';
import type {
  ChangeAFactAction,
  ChangeAFactDraft,
  ChangeAFactScreen,
  FactState,
} from '@/lib/labs/what-if-lab/change-a-fact/types';
import { readLabAsset, readLabSample, type LabAsset } from './lab-samples';

type FactPlayer = LabPlayer<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction>;

function readSampleAsset(): Extract<LabAsset, { widget_kind: 'what_if_lab' }> & {
  lab: ChangeAFactLab;
} {
  const asset = readLabSample('change_a_fact');
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'change_a_fact') {
    throw new Error('Expected change_a_fact frozen sample');
  }
  return asset as Extract<LabAsset, { widget_kind: 'what_if_lab' }> & { lab: ChangeAFactLab };
}

function playSample(): FactPlayer {
  return createLabPlayer(readSampleAsset()) as FactPlayer;
}

/** Plays the frozen sample through the deciding sentence and all 4 rounds into free play. */
function playToFree(player: FactPlayer): void {
  // Phase 1: find deciding sentence
  player.act({ type: 'click_sentence', sentenceId: 'stock' });
  player.act({ type: 'next' });
  // Round 0 (switch -> empty)
  player.act({ type: 'switch_fact', factId: 'stock', to: 'other' });
  player.act({ type: 'next' });
  // Round 1 (trick -> empty stays best)
  player.act({ type: 'pick_answer', answerId: 'empty' });
  player.act({ type: 'next' });
  // Round 2 (switch -> full)
  player.act({ type: 'switch_fact', factId: 'found', to: 'other' });
  player.act({ type: 'next' });
  // Round 3 (last round, switch -> part -> enters free immediately)
  player.act({ type: 'switch_fact', factId: 'page', to: 'start' });
}

function expectRpc400(run: () => void): RpcValidationError {
  try {
    run();
  } catch (err) {
    expect(err).toBeInstanceOf(RpcValidationError);
    expect((err as RpcValidationError).statusCode).toBe(400);
    return err as RpcValidationError;
  }
  throw new Error('Expected RpcValidationError(400) to be thrown');
}

function renderViewHtml(
  screen: ChangeAFactScreen,
  options?: { actionCount?: number; completed?: boolean }
): string {
  const dataModel = new DataModel({
    whatIfLab: {
      lab: {
        form: 'change_a_fact',
        actionCount: options?.actionCount ?? 0,
        lastSubmissionId: null,
        screen,
      },
      labDraft: {},
      completed: options?.completed ?? screen.phase === 'free',
    },
  });
  const context = {
    componentModel: {
      id: 'root',
      type: 'WhatIfLab',
      properties: { title: 'Fernhill plant search', statePath: '/whatIfLab' },
    },
    dataContext: {
      surface: { id: 'stage_asset_ll_frozen_lab_fact' },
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
    hideHeader: true,
  };
  return renderToStaticMarkup(
    React.createElement(
      WidgetCallbacksContext.Provider,
      { value: callbacks },
      React.createElement(ChangeAFactView, { context })
    )
  );
}

describe('What-if Lab: change_a_fact form (#164)', () => {
  it('opens in phase "find" without revealing which sentences are switchable facts or any replies', () => {
    const sample = readSampleAsset();
    const player = playSample();

    expect(player.completed).toBe(false);
    expect(player.draft).toEqual({});
    expect(player.screen).toEqual({
      phase: 'find',
      task: 'Click the sentence that decides.',
      sentences: [
        { id: 'asks', text: 'Tess wants yellow tulips.' },
        { id: 'stock', text: 'The stock list could not be opened.' },
        { id: 'found', text: 'No tulip was found.' },
        { id: 'page', text: 'One reply holds 20 plants.' },
      ],
      facts: null,
      answers: [
        { id: 'retry', text: 'Ask Tess to come back in a minute' },
        { id: 'empty', text: 'Tell Tess there are none' },
        { id: 'full', text: 'Show Tess all 90 of them' },
        { id: 'part', text: 'Show Tess 20 of them and mention the other 70' },
      ],
      bestAnswerId: 'retry',
      reply: null,
      clickedSentenceId: null,
      pickedAnswerId: null,
      solved: false,
      round: null,
      roundStart: null,
      summary: null,
    });

    const visibleSentenceTexts = new Set(sample.lab.sentences.map((s) => s.text));
    const serialized = JSON.stringify(player.screen);
    for (const s of sample.lab.sentences) {
      expect(serialized).not.toContain(s.reply);
      if (s.other) expect(serialized).not.toContain(s.other);
    }
    expect(player.screen.summary).toBeNull();
    for (const a of player.screen.answers) {
      expect(Object.keys(a).sort()).toEqual(['id', 'text']);
    }
    for (const a of sample.lab.answers) {
      if (a.fits && !visibleSentenceTexts.has(a.fits)) {
        expect(serialized).not.toContain(a.fits);
      }
    }
  });

  it('gives each non-deciding sentence its own wrong reply and keeps facts hidden until Next question', () => {
    const player = playSample();

    player.act({ type: 'click_sentence', sentenceId: 'asks' });
    expect(player.screen.phase).toBe('find');
    expect(player.screen.solved).toBe(false);
    expect(player.screen.facts).toBeNull();
    expect(player.screen.clickedSentenceId).toBe('asks');
    expect(player.screen.reply).toEqual({
      tone: 'wrong',
      text: 'True, but every answer still fits it.',
    });

    player.act({ type: 'click_sentence', sentenceId: 'found' });
    expect(player.screen.solved).toBe(false);
    expect(player.screen.clickedSentenceId).toBe('found');
    expect(player.screen.reply).toEqual({
      tone: 'wrong',
      text: "True, but the list never opened, so this doesn't tell you much.",
    });

    player.act({ type: 'click_sentence', sentenceId: 'page' });
    expect(player.screen.solved).toBe(false);
    expect(player.screen.clickedSentenceId).toBe('page');
    expect(player.screen.reply).toEqual({
      tone: 'wrong',
      text: "True, but the size of a reply doesn't matter yet.",
    });

    // Clicking the deciding sentence solves the first task, still keeping facts hidden until "next"
    player.act({ type: 'click_sentence', sentenceId: 'stock' });
    expect(player.screen.phase).toBe('find');
    expect(player.screen.solved).toBe(true);
    expect(player.screen.facts).toBeNull();
    expect(player.screen.clickedSentenceId).toBe('stock');
    expect(player.screen.reply).toEqual({
      tone: 'right',
      text: 'Nobody knows yet if there are tulips, so Tess can only wait.',
    });
    expect(player.completed).toBe(false);
  });

  it('reverts any prior wrong switch before another switch and clears reply when clicking back to roundStart', () => {
    const player = playSample();
    player.act({ type: 'click_sentence', sentenceId: 'stock' });
    player.act({ type: 'next' });

    expect(player.screen.phase).toBe('switch');
    expect(player.screen.round).toBe(0);
    expect(player.screen.task).toBe('Change one fact so that B becomes the best answer.');
    expect(player.screen.bestAnswerId).toBe('retry');
    expect(player.screen.reply).toBeNull();
    expect(player.screen.solved).toBe(false);
    expect(player.screen.roundStart).toEqual({ stock: 'start', found: 'start', page: 'start' });

    // Wrong switch 1: found -> other
    player.act({ type: 'switch_fact', factId: 'found', to: 'other' });
    expect(player.screen.solved).toBe(false);
    expect(player.screen.bestAnswerId).toBe('retry');
    expect(player.screen.reply).toEqual({
      tone: 'wrong',
      text: "The list still didn't open, so A stays the best answer.",
    });
    expect(player.screen.facts?.found.state).toBe('other');
    expect(player.screen.facts?.stock.state).toBe('start');
    expect(player.screen.facts?.page.state).toBe('start');

    // Wrong switch 2: page -> other reverts found back to start first (always one change)
    player.act({ type: 'switch_fact', factId: 'page', to: 'other' });
    expect(player.screen.solved).toBe(false);
    expect(player.screen.bestAnswerId).toBe('retry');
    expect(player.screen.reply).toEqual({
      tone: 'wrong',
      text: "The list still didn't open, so the size of a reply doesn't matter.",
    });
    expect(player.screen.facts?.found.state).toBe('start');
    expect(player.screen.facts?.page.state).toBe('other');

    // Contract revert rule: clicking wrongly switched fact back to roundStart clears reply to null
    player.act({ type: 'switch_fact', factId: 'page', to: 'start' });
    expect(player.screen.solved).toBe(false);
    expect(player.screen.bestAnswerId).toBe('retry');
    expect(player.screen.reply).toBeNull();
    expect(player.screen.facts?.stock.state).toBe('start');
    expect(player.screen.facts?.found.state).toBe('start');
    expect(player.screen.facts?.page.state).toBe('start');

    // Make a wrong switch again, then switch the solving fact: wrong switch reverts first
    player.act({ type: 'switch_fact', factId: 'found', to: 'other' });
    expect(player.screen.facts?.found.state).toBe('other');

    player.act({ type: 'switch_fact', factId: 'stock', to: 'other' });
    expect(player.screen.phase).toBe('switch');
    expect(player.screen.solved).toBe(true);
    expect(player.screen.bestAnswerId).toBe('empty');
    expect(player.screen.facts?.stock.state).toBe('other');
    expect(player.screen.facts?.found.state).toBe('start');
    expect(player.screen.facts?.page.state).toBe('start');
    expect(player.screen.reply).toEqual({
      tone: 'right',
      text: 'The list opened and has no tulip. Tess can stop waiting.',
    });
  });

  it('handles the trick round for both a right pick and a wrong pick and carries facts forward', () => {
    const enterTrick = () => {
      const p = playSample();
      p.act({ type: 'click_sentence', sentenceId: 'stock' });
      p.act({ type: 'next' });
      p.act({ type: 'switch_fact', factId: 'stock', to: 'other' });
      p.act({ type: 'next' });
      return p;
    };

    // Right pick path
    const rightPlayer = enterTrick();
    expect(rightPlayer.screen.phase).toBe('trick');
    expect(rightPlayer.screen.round).toBe(1);
    expect(rightPlayer.screen.task).toBe(
      'One reply now holds 100 plants. Which answer is best now?'
    );
    expect(rightPlayer.screen.bestAnswerId).toBeNull();
    expect(rightPlayer.screen.pickedAnswerId).toBeNull();
    expect(rightPlayer.screen.reply).toBeNull();
    expect(rightPlayer.screen.solved).toBe(false);
    // Widget flipped page from start -> other while keeping stock=other, found=start
    expect(rightPlayer.screen.facts?.stock.state).toBe('other');
    expect(rightPlayer.screen.facts?.found.state).toBe('start');
    expect(rightPlayer.screen.facts?.page.state).toBe('other');

    rightPlayer.act({ type: 'pick_answer', answerId: 'empty' });
    expect(rightPlayer.screen.phase).toBe('trick');
    expect(rightPlayer.screen.solved).toBe(true);
    expect(rightPlayer.screen.bestAnswerId).toBe('empty');
    expect(rightPlayer.screen.pickedAnswerId).toBe('empty');
    expect(rightPlayer.screen.reply).toEqual({
      tone: 'right',
      text: 'There is still no tulip to send, so the size of a reply changes nothing.',
    });

    // Wrong pick path still reveals the true best answer, marks wrong selection, and lets Next go on
    const wrongPlayer = enterTrick();
    wrongPlayer.act({ type: 'pick_answer', answerId: 'full' });
    expect(wrongPlayer.screen.phase).toBe('trick');
    expect(wrongPlayer.screen.solved).toBe(true);
    expect(wrongPlayer.screen.bestAnswerId).toBe('empty');
    expect(wrongPlayer.screen.pickedAnswerId).toBe('full');
    expect(wrongPlayer.screen.reply).toEqual({
      tone: 'wrong',
      text: 'There is still no tulip to send, so the size of a reply changes nothing.',
    });

    // Next advances into round 2 from the same facts
    wrongPlayer.act({ type: 'next' });
    expect(wrongPlayer.screen.phase).toBe('switch');
    expect(wrongPlayer.screen.round).toBe(2);
    expect(wrongPlayer.screen.bestAnswerId).toBe('empty');
    expect(wrongPlayer.screen.pickedAnswerId).toBeNull();
    expect(wrongPlayer.screen.roundStart).toEqual({
      stock: 'other',
      found: 'start',
      page: 'other',
    });
  });

  it('transitions directly to free play on solving the last round and matches all 8 hand-checked combinations', () => {
    const player = playSample();
    playToFree(player);

    expect(player.completed).toBe(true);
    expect(player.screen.phase).toBe('free');
    expect(player.screen.task).toBe('Now switch any fact you like.');
    expect(player.screen.solved).toBe(false);
    expect(player.screen.round).toBeNull();
    expect(player.screen.roundStart).toBeNull();
    expect(player.screen.bestAnswerId).toBe('part');
    expect(player.screen.reply).toEqual({
      tone: 'neutral',
      text: 'Only 20 of the 90 tulips fit, so the reply says how many there are.',
    });
    expect(player.screen.summary).toEqual([
      { answerId: 'retry', fits: 'The stock list could not be opened.' },
      { answerId: 'empty', fits: 'The list opened and has no tulip.' },
      { answerId: 'full', fits: 'The list opened and all 90 tulips fit in one reply.' },
      { answerId: 'part', fits: 'The list opened and only 20 of 90 tulips fit.' },
    ]);

    // Hand-checked truth table for every one of the 2^3 = 8 combinations:
    const expectedTable: Array<{
      facts: Record<'stock' | 'found' | 'page', FactState>;
      best: 'retry' | 'empty' | 'full' | 'part';
      why: string;
    }> = [
      {
        facts: { stock: 'start', found: 'start', page: 'start' },
        best: 'retry',
        why: 'The list never opened, so another try can still find tulips.',
      },
      {
        facts: { stock: 'start', found: 'start', page: 'other' },
        best: 'retry',
        why: 'The list never opened, so another try can still find tulips.',
      },
      {
        facts: { stock: 'start', found: 'other', page: 'start' },
        best: 'retry',
        why: 'The list never opened, so another try can still find tulips.',
      },
      {
        facts: { stock: 'start', found: 'other', page: 'other' },
        best: 'retry',
        why: 'The list never opened, so another try can still find tulips.',
      },
      {
        facts: { stock: 'other', found: 'start', page: 'start' },
        best: 'empty',
        why: 'The list opened and has no tulip. That is an answer.',
      },
      {
        facts: { stock: 'other', found: 'start', page: 'other' },
        best: 'empty',
        why: 'The list opened and has no tulip. That is an answer.',
      },
      {
        facts: { stock: 'other', found: 'other', page: 'other' },
        best: 'full',
        why: 'Tess can see all 90 tulips at once.',
      },
      {
        facts: { stock: 'other', found: 'other', page: 'start' },
        best: 'part',
        why: 'Only 20 of the 90 tulips fit, so the reply says how many there are.',
      },
    ];

    const sampleLab = readSampleAsset().lab;
    for (const row of expectedTable) {
      // Also check pure lookup directly
      expect(findBestAnswer(sampleLab, row.facts)).toMatchObject({
        best: row.best,
        why: row.why,
      });

      // Move the player in free play to this exact combination (accumulating switches!)
      const factIds = ['stock', 'found', 'page'] as const;
      const diffs = factIds.filter((id) => player.screen.facts?.[id].state !== row.facts[id]);
      if (diffs.length === 0) {
        const flipTo: FactState = row.facts.stock === 'start' ? 'other' : 'start';
        player.act({ type: 'switch_fact', factId: 'stock', to: flipTo });
        player.act({ type: 'switch_fact', factId: 'stock', to: row.facts.stock });
      } else {
        for (const id of diffs) {
          player.act({ type: 'switch_fact', factId: id, to: row.facts[id] });
        }
      }

      expect(player.completed).toBe(true);
      expect(player.screen.phase).toBe('free');
      expect(player.screen.facts?.stock.state).toBe(row.facts.stock);
      expect(player.screen.facts?.found.state).toBe(row.facts.found);
      expect(player.screen.facts?.page.state).toBe(row.facts.page);
      expect(player.screen.bestAnswerId).toBe(row.best);
      expect(player.screen.reply).toEqual({ tone: 'neutral', text: row.why });
    }

    // Reset from free play goes back to initial find state
    player.act({ type: 'reset' });
    expect(player.completed).toBe(false);
    expect(player.screen.phase).toBe('find');
    expect(player.screen.facts).toBeNull();
    expect(player.screen.summary).toBeNull();
    expect(player.screen.reply).toBeNull();
    expect(player.screen.solved).toBe(false);
    expect(player.screen.bestAnswerId).toBe('retry');
  });

  it('supports multiple deciding sentences and a trick round as the last round', () => {
    const customAsset = WidgetAssetSchema.parse({
      asset_id: 'asset_custom_change_a_fact',
      lesson_id: 'topic-1-1-lesson-1',
      widget_kind: 'what_if_lab',
      title: 'Two deciding sentences',
      task_statement_ids: ['1.1'],
      source_refs: [
        { ref_type: 'doc_slug', ref_value: 'platform/handle-tool-calls', scope_constraint: 'standard' },
      ],
      lab: {
        form: 'change_a_fact',
        first_task: 'Click a deciding sentence.',
        sentences: [
          {
            id: 'intro',
            text: 'Sam asks for the gate code.',
            reply: 'Background only.',
          },
          {
            id: 'lock',
            text: 'The gate is jammed.',
            other: 'The gate works.',
            decides: true,
            reply: 'The jammed gate decides.',
          },
          {
            id: 'note',
            text: 'The keypad is offline.',
            decides: true,
            reply: 'The offline keypad also decides.',
          },
          {
            id: 'rain',
            text: 'It is dry outside.',
            other: 'It is raining.',
            reply: 'Weather does not decide.',
          },
        ],
        answers: [
          { id: 'wait', text: 'Call maintenance', fits: 'The gate is jammed.' },
          { id: 'open', text: 'Send the gate code', fits: 'The gate works.' },
          { id: 'skip', text: 'Ignore the request' },
        ],
        results: [
          { when: { lock: 'start' }, best: 'wait', why: 'The gate is jammed.' },
          { when: { lock: 'other' }, best: 'open', why: 'The gate works now.' },
        ],
        rounds: [
          {
            type: 'switch',
            task: 'Change one fact so B is best.',
            target: 'open',
            replies: {
              lock: 'Now the gate works.',
              rain: 'Still jammed.',
            },
          },
          {
            type: 'trick',
            task: 'Now it is raining. Which answer is best?',
            switches: 'rain',
            reply: 'Rain changes nothing while the gate works.',
          },
        ],
        free_task: 'Explore any fact.',
      },
    }) as LabAsset;

    // Either deciding sentence solves phase "find"
    const p1 = createLabPlayer(customAsset) as FactPlayer;
    p1.act({ type: 'click_sentence', sentenceId: 'note' });
    expect(p1.screen.solved).toBe(true);
    expect(p1.screen.reply).toEqual({ tone: 'right', text: 'The offline keypad also decides.' });

    // Trick as last round with wrong pick stays in trick until Next question, then enters neutral free play
    const p2 = createLabPlayer(customAsset) as FactPlayer;
    p2.act({ type: 'click_sentence', sentenceId: 'lock' });
    p2.act({ type: 'next' });
    p2.act({ type: 'switch_fact', factId: 'lock', to: 'other' });
    p2.act({ type: 'next' });
    expect(p2.screen.phase).toBe('trick');
    expect(p2.screen.bestAnswerId).toBeNull();

    p2.act({ type: 'pick_answer', answerId: 'wait' });
    expect(p2.screen.phase).toBe('trick');
    expect(p2.screen.solved).toBe(true);
    expect(p2.completed).toBe(false);
    expect(p2.screen.bestAnswerId).toBe('open');
    expect(p2.screen.pickedAnswerId).toBe('wait');
    expect(p2.screen.reply).toEqual({
      tone: 'wrong',
      text: 'Rain changes nothing while the gate works.',
    });
    expect(p2.screen.summary).toBeNull();

    const finalTrickWrongHtml = renderViewHtml(p2.screen, { actionCount: 5, completed: false });
    expect(finalTrickWrongHtml).toContain('data-testid="lab-feedback" data-tone="wrong"');
    expect(finalTrickWrongHtml).toContain('Not quite.');
    expect(finalTrickWrongHtml).toContain('Your selection');
    expect(finalTrickWrongHtml).toContain('Best answer now');
    expect(finalTrickWrongHtml).toContain('data-testid="lab-next-button"');
    expect(finalTrickWrongHtml).not.toMatch(/data-testid="lab-next-button"[^>]*disabled=""/);

    // Clicking Next question enters free play cleanly with neutral reply and cleared pickedAnswerId
    p2.act({ type: 'next' });
    expect(p2.screen.phase).toBe('free');
    expect(p2.completed).toBe(true);
    expect(p2.screen.solved).toBe(false);
    expect(p2.screen.round).toBeNull();
    expect(p2.screen.roundStart).toBeNull();
    expect(p2.screen.bestAnswerId).toBe('open');
    expect(p2.screen.pickedAnswerId).toBeNull();
    expect(p2.screen.reply).toEqual({
      tone: 'neutral',
      text: 'Rain changes nothing while the gate works.',
    });
    expect(p2.screen.summary).toEqual([
      { answerId: 'wait', fits: 'The gate is jammed.' },
      { answerId: 'open', fits: 'The gate works.' },
    ]);

    // Switching a fact in free still updates bestAnswerId and keeps reply neutral
    p2.act({ type: 'switch_fact', factId: 'lock', to: 'start' });
    expect(p2.screen.pickedAnswerId).toBeNull();
    expect(p2.screen.bestAnswerId).toBe('wait');
    expect(p2.screen.reply).toEqual({ tone: 'neutral', text: 'The gate is jammed.' });

    // Trick as last round with right pick enters free directly with neutral reply and null pickedAnswerId
    const p3 = createLabPlayer(customAsset) as FactPlayer;
    p3.act({ type: 'click_sentence', sentenceId: 'lock' });
    p3.act({ type: 'next' });
    p3.act({ type: 'switch_fact', factId: 'lock', to: 'other' });
    p3.act({ type: 'next' });
    p3.act({ type: 'pick_answer', answerId: 'open' });
    expect(p3.screen.phase).toBe('free');
    expect(p3.completed).toBe(true);
    expect(p3.screen.solved).toBe(false);
    expect(p3.screen.bestAnswerId).toBe('open');
    expect(p3.screen.pickedAnswerId).toBeNull();
    expect(p3.screen.reply).toEqual({
      tone: 'neutral',
      text: 'Rain changes nothing while the gate works.',
    });
    expect(p3.screen.summary).toEqual([
      { answerId: 'wait', fits: 'The gate is jammed.' },
      { answerId: 'open', fits: 'The gate works.' },
    ]);

    // QA dryRun passes on the custom lab too
    const qa = runWidgetAssetQaDryRun(customAsset);
    expect(qa.ok).toBe(true);
    expect(qa.errors).toEqual([]);
  });

  it('rejects out-of-phase, locked, and invalid actions with LabActionError (400)', () => {
    const player = playSample();

    // In find before solving
    expectRpc400(() => player.act({ type: 'next' }));
    expectRpc400(() => player.act({ type: 'switch_fact', factId: 'stock', to: 'other' }));
    expectRpc400(() => player.act({ type: 'pick_answer', answerId: 'retry' }));
    expectRpc400(() => player.act({ type: 'click_sentence', sentenceId: 'unknown_id' }));

    // In find after solving: cards are locked until next
    player.act({ type: 'click_sentence', sentenceId: 'stock' });
    expectRpc400(() => player.act({ type: 'click_sentence', sentenceId: 'asks' }));
    expectRpc400(() => player.act({ type: 'switch_fact', factId: 'stock', to: 'other' }));

    // In switch round
    player.act({ type: 'next' });
    expectRpc400(() => player.act({ type: 'next' }));
    expectRpc400(() => player.act({ type: 'click_sentence', sentenceId: 'stock' }));
    expectRpc400(() => player.act({ type: 'pick_answer', answerId: 'empty' }));
    expectRpc400(() => player.act({ type: 'switch_fact', factId: 'asks', to: 'other' }));
    expectRpc400(() => player.act({ type: 'switch_fact', factId: 'unknown_id', to: 'other' }));

    // In switch round after solving: facts are locked until next
    player.act({ type: 'switch_fact', factId: 'stock', to: 'other' });
    expectRpc400(() => player.act({ type: 'switch_fact', factId: 'found', to: 'other' }));

    // In trick round
    player.act({ type: 'next' });
    expectRpc400(() => player.act({ type: 'next' }));
    expectRpc400(() => player.act({ type: 'click_sentence', sentenceId: 'stock' }));
    expectRpc400(() => player.act({ type: 'switch_fact', factId: 'page', to: 'start' }));
    expectRpc400(() => player.act({ type: 'pick_answer', answerId: 'unknown_id' }));

    // In trick round after picking: answers are locked until next
    player.act({ type: 'pick_answer', answerId: 'empty' });
    expectRpc400(() => player.act({ type: 'pick_answer', answerId: 'full' }));

    // Reach free play
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'found', to: 'other' });
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'page', to: 'start' });
    expect(player.screen.phase).toBe('free');

    // In free play: no next, click_sentence, pick_answer, or invalid fact
    expectRpc400(() => player.act({ type: 'next' }));
    expectRpc400(() => player.act({ type: 'click_sentence', sentenceId: 'stock' }));
    expectRpc400(() => player.act({ type: 'pick_answer', answerId: 'part' }));
    expectRpc400(() => player.act({ type: 'switch_fact', factId: 'asks', to: 'other' }));
  });

  it('cleanChangeAFactDraft always returns {} without throwing', () => {
    const sample = readSampleAsset();
    const { screen } = changeAFactForm.open(sample.lab);

    for (const raw of [undefined, null, {}, { foo: 'bar' }, 'bad', 42, ['x']]) {
      expect(cleanChangeAFactDraft(screen, raw)).toEqual({});
    }
  });

  it('summarizes state for the Tutor in plain words without internal IDs and stays <= 3,200 chars', () => {
    const sample = readSampleAsset();
    const internalIds = ['asks', 'stock', 'found', 'page', 'retry', 'empty', 'full', 'part'];
    const assertNoInternalIds = (obj: Record<string, unknown>) => {
      const json = JSON.stringify(obj);
      expect(json.length).toBeLessThanOrEqual(3200);
      for (const id of internalIds) {
        // Check as whole JSON key/word boundary so normal prose words like "stock" in "stock list" don't false-positive,
        // while verifying no ID field names or standalone ID values leak.
        expect(json).not.toContain(`"${id}"`);
      }
      expect(json).not.toContain('sentenceId');
      expect(json).not.toContain('factId');
      expect(json).not.toContain('answerId');
      expect(json).not.toContain('bestAnswerId');
      expect(json).not.toContain('clickedSentenceId');
      expect(json).not.toContain('pickedAnswerId');
    };

    const player = playSample();

    // 1. Open ("find")
    const openState = openLab('what_if_lab', sample.lab);
    const openSummary = summarizeLabForTutor('what_if_lab', openState as unknown as Record<string, unknown>);
    assertNoInternalIds(openSummary);
    expect(openSummary).toMatchObject({
      task: 'Click the sentence that decides.',
      stage: 'Find the deciding sentence',
      bestAnswerNow: 'A: Ask Tess to come back in a minute',
      completed: false,
    });
    expect(openSummary).not.toHaveProperty('switchableFacts');
    expect(JSON.stringify(openSummary)).not.toContain('The stock list opened.');

    // 2. Switch round after a wrong switch
    player.act({ type: 'click_sentence', sentenceId: 'stock' });
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'found', to: 'other' });
    const switchSummary = summarizeChangeAFactForTutor({
      screen: player.screen,
      draft: {},
      completed: false,
    });
    assertNoInternalIds(switchSummary);
    expect(switchSummary).toMatchObject({
      stage: 'Round 1: change one fact',
      bestAnswerNow: 'A: Ask Tess to come back in a minute',
      lastReply: {
        outcome: 'Not quite',
        text: "The list still didn't open, so A stays the best answer.",
      },
    });
    expect(switchSummary.switchableFacts).toEqual([
      { current: 'The stock list could not be opened.', alternative: 'The stock list opened.' },
      { current: '90 tulips were found.', alternative: 'No tulip was found.' },
      { current: 'One reply holds 20 plants.', alternative: 'One reply holds 100 plants.' },
    ]);

    // 3. Trick round before pick and after wrong pick
    player.act({ type: 'switch_fact', factId: 'stock', to: 'other' });
    player.act({ type: 'next' });
    const trickBefore = summarizeChangeAFactForTutor({
      screen: player.screen,
      draft: {},
      completed: false,
    });
    assertNoInternalIds(trickBefore);
    expect(trickBefore).toMatchObject({
      stage: 'Round 2: pick the best answer',
      bestAnswerNow: 'Hidden until an answer is picked',
    });

    player.act({ type: 'pick_answer', answerId: 'full' });
    const trickAfter = summarizeChangeAFactForTutor({
      screen: player.screen,
      draft: {},
      completed: false,
    });
    assertNoInternalIds(trickAfter);
    expect(trickAfter).toMatchObject({
      bestAnswerNow: 'B: Tell Tess there are none',
      pickedAnswer: 'C: Show Tess all 90 of them',
      readyForNextQuestion: true,
      lastReply: {
        outcome: 'Not quite',
        text: 'There is still no tulip to send, so the size of a reply changes nothing.',
      },
    });

    // 4. Free play
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'found', to: 'other' });
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'page', to: 'start' });
    const freeSummary = summarizeChangeAFactForTutor({
      screen: player.screen,
      draft: {},
      completed: true,
    });
    assertNoInternalIds(freeSummary);
    expect(freeSummary).toMatchObject({
      stage: 'All rounds finished; free exploration',
      bestAnswerNow: 'D: Show Tess 20 of them and mention the other 70',
      lastReply: {
        text: 'Only 20 of the 90 tulips fit, so the reply says how many there are.',
      },
      whenEachAnswerFits: [
        'A: The stock list could not be opened.',
        'B: The list opened and has no tulip.',
        'C: The list opened and all 90 tulips fit in one reply.',
        'D: The list opened and only 20 of 90 tulips fit.',
      ],
    });

    // 5. Oversized synthetic screen still stays strictly <= 3,150 chars (<= 3,200 with completed)
    const longText = 'word '.repeat(120).trim();
    const oversizedScreen: ChangeAFactScreen = {
      ...player.screen,
      task: longText,
      sentences: player.screen.sentences.map((s) => ({ ...s, text: longText })),
      facts: Object.fromEntries(
        Object.entries(player.screen.facts!).map(([k, v]) => [
          k,
          { ...v, start: longText, other: longText },
        ])
      ),
      answers: player.screen.answers.map((a) => ({ ...a, text: longText })),
      reply: { tone: 'neutral', text: longText },
      summary: player.screen.summary!.map((item) => ({ ...item, fits: longText })),
    };
    const trimmed = summarizeChangeAFactForTutor({
      screen: oversizedScreen,
      draft: {},
      completed: true,
    });
    expect(JSON.stringify({ ...trimmed, completed: true }).length).toBeLessThanOrEqual(3200);
  });

  it('passes full production QA dryRun on the frozen sample across all rounds and all 8 combinations', () => {
    const qa = runWidgetAssetQaDryRun(readSampleAsset());
    expect(qa.ok).toBe(true);
    expect(qa.errors).toEqual([]);
    expect(qa.rpcExecuted).toEqual(
      expect.arrayContaining([
        'runWhatIfLab:open',
        'runWhatIfLab:find:asks',
        'runWhatIfLab:find:stock',
        'runWhatIfLab:find:found',
        'runWhatIfLab:find:page',
        'runWhatIfLab:round_0:wrong:found',
        'runWhatIfLab:round_0:wrong:page',
        'runWhatIfLab:round_0:revert:page',
        'runWhatIfLab:round_0:solve:stock',
        'runWhatIfLab:round_1:trick:right:empty',
        'runWhatIfLab:round_1:trick:wrong:retry',
        'runWhatIfLab:round_2:solve:found',
        'runWhatIfLab:round_3:solve:page',
        'runWhatIfLab:free:stock=start,found=start,page=start',
        'runWhatIfLab:free:stock=start,found=start,page=other',
        'runWhatIfLab:free:stock=start,found=other,page=start',
        'runWhatIfLab:free:stock=start,found=other,page=other',
        'runWhatIfLab:free:stock=other,found=start,page=start',
        'runWhatIfLab:free:stock=other,found=start,page=other',
        'runWhatIfLab:free:stock=other,found=other,page=start',
        'runWhatIfLab:free:stock=other,found=other,page=other',
        'runWhatIfLab:reset',
      ])
    );
  });

  it('renders ChangeAFactView cleanly across open, wrong, solved, trick, free, and post-reset states', () => {
    const player = playSample();

    // 1. Open state: no outer .panel wrapper (eliminating nested panels), no Ask about this, Next disabled, Best answer now on A
    const openHtml = renderViewHtml(player.screen);
    expect(openHtml).toMatch(/data-testid="what-if-lab-widget"/);
    expect(openHtml.match(/\bpanel\b/g)).toBeNull();
    expect(openHtml).not.toMatch(/What-if Lab|Request Lab/);
    expect(openHtml).toContain('Click the sentence that decides.');
    expect(openHtml).toContain('data-testid="lab-card-stock"');
    expect(openHtml).toContain('Best answer now');
    expect(openHtml).toContain('data-testid="lab-next-button"');
    expect(openHtml).toMatch(/data-testid="lab-next-button"[^>]*disabled=""/);
    expect(openHtml).not.toContain('data-testid="lab-ask-button"');
    expect(openHtml).not.toContain('data-testid="lab-feedback"');
    expect(openHtml).not.toContain('data-testid="lab-summary"');

    // 2. Wrong switch in round 0: non-fact is plain text, FeedbackBox is red, Ask about this appears
    player.act({ type: 'click_sentence', sentenceId: 'stock' });
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'found', to: 'other' });
    const wrongHtml = renderViewHtml(player.screen, { actionCount: 3 });
    expect(wrongHtml).not.toContain('data-testid="lab-card-asks"');
    expect(wrongHtml).toContain('Tess wants yellow tulips.');
    expect(wrongHtml).toContain('data-testid="lab-card-stock-start"');
    expect(wrongHtml).toContain('data-testid="lab-card-stock-other"');
    expect(wrongHtml).toContain('data-testid="lab-feedback" data-tone="wrong"');
    expect(wrongHtml).toContain('Not quite.');
    expect(wrongHtml).toContain('data-testid="lab-ask-button"');
    expect(wrongHtml).toMatch(/data-testid="lab-next-button"[^>]*disabled=""/);

    // 3. Solved switch in round 0: FeedbackBox is green, Next enabled
    player.act({ type: 'switch_fact', factId: 'stock', to: 'other' });
    const solvedHtml = renderViewHtml(player.screen, { actionCount: 4 });
    expect(solvedHtml).toContain('data-testid="lab-feedback" data-tone="right"');
    expect(solvedHtml).toContain('Correct.');
    expect(solvedHtml).not.toMatch(/data-testid="lab-next-button"[^>]*disabled=""/);

    // 4. Trick round before pick: no "Best answer now", answers enabled
    player.act({ type: 'next' });
    const trickBeforeHtml = renderViewHtml(player.screen, { actionCount: 5 });
    expect(trickBeforeHtml).not.toContain('Best answer now');
    expect(trickBeforeHtml).not.toMatch(
      /data-testid="lab-card-answer-empty"[\s\S]*?<input[^>]*disabled=""/
    );

    // 5. Trick round after wrong pick: "Your selection" on wrong pick, "Best answer now" on B
    player.act({ type: 'pick_answer', answerId: 'full' });
    const trickWrongHtml = renderViewHtml(player.screen, { actionCount: 6 });
    expect(trickWrongHtml).toContain('Your selection');
    expect(trickWrongHtml).toContain('Best answer now');
    expect(trickWrongHtml).toContain('data-testid="lab-feedback" data-tone="wrong"');

    // 6. Free play after last round: neutral ResultBox, summary list, no Next question button
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'found', to: 'other' });
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'page', to: 'start' });
    const freeHtml = renderViewHtml(player.screen, { actionCount: 10, completed: true });
    expect(freeHtml).toContain('Now switch any fact you like.');
    expect(freeHtml).toContain('data-testid="lab-result" data-tone="neutral"');
    expect(freeHtml).not.toContain('data-testid="lab-feedback"');
    expect(freeHtml).toContain('data-testid="lab-summary"');
    expect(freeHtml).toContain('The list opened and has no tulip.');
    expect(freeHtml).not.toContain('data-testid="lab-next-button"');
    expect(freeHtml).toContain('data-testid="lab-reset-button"');
    expect(freeHtml).toContain('data-testid="lab-ask-button"');

    // 7. After Reset (even with actionCount > 0!), Ask about this is hidden again
    player.act({ type: 'reset' });
    const resetHtml = renderViewHtml(player.screen, { actionCount: 11, completed: false });
    expect(resetHtml).not.toContain('data-testid="lab-ask-button"');
    expect(resetHtml).not.toContain('data-testid="lab-summary"');
    expect(resetHtml).toContain('data-testid="lab-next-button"');
  });
});

// Hand-derived expectations for Lesson 2.2.1 Step 3 from ticket-164.md (NEVER copied from YAML).
const OWL_SEARCH_ASSET_ID = 'asset_d2_t2_l1_owl_search_lab';

const OWL_EXPECTED_SENTENCES = [
  { id: 'reader', text: 'A reader asks for books about owls.' },
  { id: 'action', text: 'Claude searches the catalogue.' },
  { id: 'search', text: 'The search stopped early.' },
  { id: 'found', text: 'It found no book.' },
  { id: 'reply_size', text: 'One reply holds 50 books.' },
] as const;

const OWL_EXPECTED_ANSWERS = [
  { id: 'retry', text: 'An error that can be tried again' },
  { id: 'empty', text: 'A success with an empty list' },
  { id: 'full', text: 'A success with the full list' },
  {
    id: 'part',
    text: 'A success with the first 50, the full count and how to get the rest',
  },
] as const;

const OWL_EXPECTED_FACT_TEXTS = {
  search: { start: 'The search stopped early.', other: 'The search finished.' },
  found: { start: 'It found no book.', other: 'It found 120 books.' },
  reply_size: { start: 'One reply holds 50 books.', other: 'One reply holds 200 books.' },
} as const;

const OWL_HAND_DERIVED_TRUTH_TABLE: ReadonlyArray<{
  facts: Record<'search' | 'found' | 'reply_size', FactState>;
  best: 'retry' | 'empty' | 'full' | 'part';
}> = [
  { facts: { search: 'start', found: 'start', reply_size: 'start' }, best: 'retry' },
  { facts: { search: 'start', found: 'start', reply_size: 'other' }, best: 'retry' },
  { facts: { search: 'start', found: 'other', reply_size: 'start' }, best: 'retry' },
  { facts: { search: 'start', found: 'other', reply_size: 'other' }, best: 'retry' },
  { facts: { search: 'other', found: 'start', reply_size: 'start' }, best: 'empty' },
  { facts: { search: 'other', found: 'start', reply_size: 'other' }, best: 'empty' },
  { facts: { search: 'other', found: 'other', reply_size: 'other' }, best: 'full' },
  { facts: { search: 'other', found: 'other', reply_size: 'start' }, best: 'part' },
];

function readOwlSearchAsset(): Extract<LabAsset, { widget_kind: 'what_if_lab' }> & {
  lab: ChangeAFactLab;
} {
  const asset = readLabAsset(OWL_SEARCH_ASSET_ID);
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'change_a_fact') {
    throw new Error(`Expected change_a_fact lab for ${OWL_SEARCH_ASSET_ID}`);
  }
  return asset as Extract<LabAsset, { widget_kind: 'what_if_lab' }> & { lab: ChangeAFactLab };
}

function playOwlSearch(): FactPlayer {
  return createLabPlayer(readOwlSearchAsset()) as FactPlayer;
}

function enterOwlTrickRound(): FactPlayer {
  const player = playOwlSearch();
  player.act({ type: 'click_sentence', sentenceId: 'search' });
  player.act({ type: 'next' });
  player.act({ type: 'switch_fact', factId: 'search', to: 'other' });
  player.act({ type: 'next' });
  return player;
}

function playOwlToFree(player: FactPlayer): void {
  player.act({ type: 'click_sentence', sentenceId: 'search' });
  player.act({ type: 'next' });
  player.act({ type: 'switch_fact', factId: 'search', to: 'other' });
  player.act({ type: 'next' });
  player.act({ type: 'pick_answer', answerId: 'empty' });
  player.act({ type: 'next' });
  player.act({ type: 'switch_fact', factId: 'found', to: 'other' });
  player.act({ type: 'next' });
  player.act({ type: 'switch_fact', factId: 'reply_size', to: 'start' });
}

describe('What-if Lab: Lesson 2.2.1 Step 3 owl search lab (asset_d2_t2_l1_owl_search_lab, #164)', () => {
  it('opens in phase "find" with exact sentences and A-D answers while hiding switchable facts and secrets', () => {
    const asset = readOwlSearchAsset();
    const opened = openLab('what_if_lab', asset.lab);
    expect(opened.lab.actionCount).toBe(0);
    expect(opened.lab.lastSubmissionId).toBeNull();

    const player = playOwlSearch();
    expect(player.completed).toBe(false);
    expect(player.draft).toEqual({});
    expect(player.screen).toEqual({
      phase: 'find',
      task: 'Click the sentence that decides.',
      sentences: OWL_EXPECTED_SENTENCES.map((s) => ({ id: s.id, text: s.text })),
      facts: null,
      answers: OWL_EXPECTED_ANSWERS.map((a) => ({ id: a.id, text: a.text })),
      bestAnswerId: 'retry',
      reply: null,
      clickedSentenceId: null,
      pickedAnswerId: null,
      solved: false,
      round: null,
      roundStart: null,
      summary: null,
    });

    for (const s of player.screen.sentences) {
      expect(Object.keys(s).sort()).toEqual(['id', 'text']);
    }
    for (const a of player.screen.answers) {
      expect(Object.keys(a).sort()).toEqual(['id', 'text']);
    }

    const visibleSentenceTexts = new Set<string>(OWL_EXPECTED_SENTENCES.map((s) => s.text));
    const serialized = JSON.stringify(player.screen);

    // Must never reveal alternative fact texts or secret fields before the deciding sentence is found
    expect(serialized).not.toContain(OWL_EXPECTED_FACT_TEXTS.search.other);
    expect(serialized).not.toContain(OWL_EXPECTED_FACT_TEXTS.found.other);
    expect(serialized).not.toContain(OWL_EXPECTED_FACT_TEXTS.reply_size.other);
    expect(serialized).not.toContain('"decides"');
    expect(serialized).not.toContain('"fits"');
    expect(serialized).not.toContain('"results"');
    expect(serialized).not.toContain('"rounds"');
    expect(serialized).not.toContain('"replies"');

    for (const s of asset.lab.sentences) {
      expect(serialized).not.toContain(s.reply);
      if (s.other) expect(serialized).not.toContain(s.other);
    }
    for (const a of asset.lab.answers) {
      if (a.fits && !visibleSentenceTexts.has(a.fits)) {
        expect(serialized).not.toContain(a.fits);
      }
    }
    for (const r of asset.lab.results) {
      expect(serialized).not.toContain(r.why);
    }
    for (const round of asset.lab.rounds) {
      expect(serialized).not.toContain(round.task);
      if (round.type === 'switch') {
        for (const text of Object.values(round.replies)) {
          expect(serialized).not.toContain(text);
        }
      } else {
        expect(serialized).not.toContain(round.reply);
      }
    }
  });

  it('Phase 1 ("find"): gives each of the 4 non-deciding sentences a distinct wrong reply and solves only on "search"', () => {
    const player = playOwlSearch();
    const nonDecidingIds = ['reader', 'action', 'found', 'reply_size'] as const;
    const wrongReplies: string[] = [];

    for (const sentenceId of nonDecidingIds) {
      player.act({ type: 'click_sentence', sentenceId });
      expect(player.screen.phase).toBe('find');
      expect(player.screen.solved).toBe(false);
      expect(player.screen.facts).toBeNull();
      expect(player.screen.summary).toBeNull();
      expect(player.screen.bestAnswerId).toBe('retry');
      expect(player.screen.clickedSentenceId).toBe(sentenceId);
      expect(player.completed).toBe(false);
      expect(player.screen.reply?.tone).toBe('wrong');
      expect(player.screen.reply?.text.trim().length).toBeGreaterThan(0);
      wrongReplies.push(player.screen.reply!.text);
      expectRpc400(() => player.act({ type: 'next' }));
    }

    // AC-2: Every other sentence gives its own distinct reply
    expect(new Set(wrongReplies).size).toBe(nonDecidingIds.length);

    // Clicking the deciding sentence solves "find", reveals reply, keeps facts hidden until "next"
    player.act({ type: 'click_sentence', sentenceId: 'search' });
    expect(player.screen.phase).toBe('find');
    expect(player.screen.solved).toBe(true);
    expect(player.screen.facts).toBeNull();
    expect(player.screen.summary).toBeNull();
    expect(player.screen.bestAnswerId).toBe('retry');
    expect(player.screen.clickedSentenceId).toBe('search');
    expect(player.screen.reply?.tone).toBe('right');
    expect(player.screen.reply?.text.trim().length).toBeGreaterThan(0);
    expect(player.completed).toBe(false);

    // Cards are locked after solving until "next"
    expectRpc400(() => player.act({ type: 'click_sentence', sentenceId: 'reader' }));
  });

  it('walks all 4 rounds (R0 switch -> B, R1 trick -> B stays, R2 switch -> C, R3 switch -> D/free) with manual and auto-revert', () => {
    const player = playOwlSearch();
    player.act({ type: 'click_sentence', sentenceId: 'search' });

    // Advance into R0 (switch -> empty / B)
    player.act({ type: 'next' });
    expect(player.screen.phase).toBe('switch');
    expect(player.screen.round).toBe(0);
    expect(player.screen.solved).toBe(false);
    expect(player.screen.bestAnswerId).toBe('retry');
    expect(player.screen.reply).toBeNull();
    expect(player.screen.facts).toEqual({
      search: { ...OWL_EXPECTED_FACT_TEXTS.search, state: 'start' },
      found: { ...OWL_EXPECTED_FACT_TEXTS.found, state: 'start' },
      reply_size: { ...OWL_EXPECTED_FACT_TEXTS.reply_size, state: 'start' },
    });
    expect(player.screen.roundStart).toEqual({
      search: 'start',
      found: 'start',
      reply_size: 'start',
    });

    // R0 wrong switch (found -> other)
    player.act({ type: 'switch_fact', factId: 'found', to: 'other' });
    expect(player.screen.phase).toBe('switch');
    expect(player.screen.solved).toBe(false);
    expect(player.screen.bestAnswerId).toBe('retry');
    expect(player.screen.reply?.tone).toBe('wrong');
    expect(player.screen.reply?.text.trim().length).toBeGreaterThan(0);
    expect(player.screen.facts?.found.state).toBe('other');

    // R0 manual revert back to roundStart clears reply to null
    player.act({ type: 'switch_fact', factId: 'found', to: 'start' });
    expect(player.screen.phase).toBe('switch');
    expect(player.screen.solved).toBe(false);
    expect(player.screen.bestAnswerId).toBe('retry');
    expect(player.screen.reply).toBeNull();
    expect(player.screen.facts?.search.state).toBe('start');
    expect(player.screen.facts?.found.state).toBe('start');
    expect(player.screen.facts?.reply_size.state).toBe('start');

    // R0 auto-revert: wrong switch found -> other, then reply_size -> other auto-reverts found to start
    player.act({ type: 'switch_fact', factId: 'found', to: 'other' });
    expect(player.screen.facts?.found.state).toBe('other');
    player.act({ type: 'switch_fact', factId: 'reply_size', to: 'other' });
    expect(player.screen.solved).toBe(false);
    expect(player.screen.bestAnswerId).toBe('retry');
    expect(player.screen.reply?.tone).toBe('wrong');
    expect(player.screen.facts?.found.state).toBe('start');
    expect(player.screen.facts?.reply_size.state).toBe('other');

    // R0 solve (search -> other): auto-reverts reply_size back to start, moves best answer to B (empty)
    player.act({ type: 'switch_fact', factId: 'search', to: 'other' });
    expect(player.screen.phase).toBe('switch');
    expect(player.screen.round).toBe(0);
    expect(player.screen.solved).toBe(true);
    expect(player.screen.bestAnswerId).toBe('empty');
    expect(player.screen.reply?.tone).toBe('right');
    expect(player.screen.reply?.text.trim().length).toBeGreaterThan(0);
    expect(player.screen.facts?.search.state).toBe('other');
    expect(player.screen.facts?.found.state).toBe('start');
    expect(player.screen.facts?.reply_size.state).toBe('start');
    expect(player.completed).toBe(false);

    // Advance into R1 (trick round: widget flips reply_size -> other, hides bestAnswerId until pick)
    player.act({ type: 'next' });
    expect(player.screen.phase).toBe('trick');
    expect(player.screen.round).toBe(1);
    expect(player.screen.task).toBe('One reply now holds 200 books. Which answer is best now?');
    expect(player.screen.bestAnswerId).toBeNull();
    expect(player.screen.pickedAnswerId).toBeNull();
    expect(player.screen.reply).toBeNull();
    expect(player.screen.solved).toBe(false);
    expect(player.screen.facts?.search.state).toBe('other');
    expect(player.screen.facts?.found.state).toBe('start');
    expect(player.screen.facts?.reply_size.state).toBe('other');
    expectRpc400(() => player.act({ type: 'next' }));
    expectRpc400(() => player.act({ type: 'switch_fact', factId: 'found', to: 'other' }));

    // Test all 3 wrong trick picks (retry, full, part) on independent branches since trick allows 1 pick
    for (const wrongAnswerId of ['retry', 'full', 'part'] as const) {
      const branch = enterOwlTrickRound();
      branch.act({ type: 'pick_answer', answerId: wrongAnswerId });
      expect(branch.screen.phase).toBe('trick');
      expect(branch.screen.round).toBe(1);
      expect(branch.screen.reply?.tone).toBe('wrong');
      expect(branch.screen.reply?.text.trim().length).toBeGreaterThan(0);
      expect(branch.screen.pickedAnswerId).toBe(wrongAnswerId);
      expect(branch.screen.bestAnswerId).toBe('empty');
      expect(branch.screen.solved).toBe(true);
      expect(branch.completed).toBe(false);
      // Cannot pick a second answer after picking once
      expectRpc400(() => branch.act({ type: 'pick_answer', answerId: 'empty' }));
      // Next is unlocked and advances to R2 with B still best
      branch.act({ type: 'next' });
      expect(branch.screen.phase).toBe('switch');
      expect(branch.screen.round).toBe(2);
      expect(branch.screen.bestAnswerId).toBe('empty');
    }

    // Right pick (empty / B) on main player
    player.act({ type: 'pick_answer', answerId: 'empty' });
    expect(player.screen.phase).toBe('trick');
    expect(player.screen.round).toBe(1);
    expect(player.screen.reply?.tone).toBe('right');
    expect(player.screen.reply?.text.trim().length).toBeGreaterThan(0);
    expect(player.screen.pickedAnswerId).toBe('empty');
    expect(player.screen.bestAnswerId).toBe('empty');
    expect(player.screen.solved).toBe(true);
    expect(player.completed).toBe(false);

    // Advance into R2 (switch -> full / C)
    player.act({ type: 'next' });
    expect(player.screen.phase).toBe('switch');
    expect(player.screen.round).toBe(2);
    expect(player.screen.bestAnswerId).toBe('empty');
    expect(player.screen.pickedAnswerId).toBeNull();
    expect(player.screen.reply).toBeNull();
    expect(player.screen.solved).toBe(false);
    expect(player.screen.roundStart).toEqual({
      search: 'other',
      found: 'start',
      reply_size: 'other',
    });

    // R2 wrong switch (search -> start -> A), auto-revert via reply_size -> start -> B, manual revert -> reply null
    player.act({ type: 'switch_fact', factId: 'search', to: 'start' });
    expect(player.screen.reply?.tone).toBe('wrong');
    expect(player.screen.bestAnswerId).toBe('retry');
    expect(player.screen.facts?.search.state).toBe('start');

    player.act({ type: 'switch_fact', factId: 'reply_size', to: 'start' });
    expect(player.screen.reply?.tone).toBe('wrong');
    expect(player.screen.bestAnswerId).toBe('empty');
    expect(player.screen.facts?.search.state).toBe('other');
    expect(player.screen.facts?.reply_size.state).toBe('start');

    player.act({ type: 'switch_fact', factId: 'reply_size', to: 'other' });
    expect(player.screen.reply).toBeNull();
    expect(player.screen.bestAnswerId).toBe('empty');
    expect(player.screen.facts?.reply_size.state).toBe('other');

    // R2 solve (found -> other -> C / full)
    player.act({ type: 'switch_fact', factId: 'found', to: 'other' });
    expect(player.screen.phase).toBe('switch');
    expect(player.screen.round).toBe(2);
    expect(player.screen.solved).toBe(true);
    expect(player.screen.bestAnswerId).toBe('full');
    expect(player.screen.reply?.tone).toBe('right');
    expect(player.screen.reply?.text.trim().length).toBeGreaterThan(0);
    expect(player.completed).toBe(false);

    // Advance into R3 (last round: switch -> part / D)
    player.act({ type: 'next' });
    expect(player.screen.phase).toBe('switch');
    expect(player.screen.round).toBe(3);
    expect(player.screen.bestAnswerId).toBe('full');
    expect(player.screen.reply).toBeNull();
    expect(player.screen.solved).toBe(false);
    expect(player.screen.roundStart).toEqual({
      search: 'other',
      found: 'other',
      reply_size: 'other',
    });

    // R3 wrong switch (found -> start -> B), manual revert clears reply -> C
    player.act({ type: 'switch_fact', factId: 'found', to: 'start' });
    expect(player.screen.reply?.tone).toBe('wrong');
    expect(player.screen.bestAnswerId).toBe('empty');

    player.act({ type: 'switch_fact', factId: 'found', to: 'other' });
    expect(player.screen.reply).toBeNull();
    expect(player.screen.bestAnswerId).toBe('full');

    // R3 solve (reply_size -> start -> D / part) enters "free" immediately with completed: true and summary A-D
    player.act({ type: 'switch_fact', factId: 'reply_size', to: 'start' });
    expect(player.screen.phase).toBe('free');
    expect(player.completed).toBe(true);
    expect(player.screen.task).toBe('Now switch any fact you like.');
    expect(player.screen.round).toBeNull();
    expect(player.screen.roundStart).toBeNull();
    expect(player.screen.solved).toBe(false);
    expect(player.screen.bestAnswerId).toBe('part');
    expect(player.screen.reply?.tone).toBe('neutral');
    expect(player.screen.reply?.text.trim().length).toBeGreaterThan(0);
    expect(player.screen.facts?.search.state).toBe('other');
    expect(player.screen.facts?.found.state).toBe('other');
    expect(player.screen.facts?.reply_size.state).toBe('start');
    expect(player.screen.summary).not.toBeNull();
    expect(player.screen.summary!.map((item) => item.answerId)).toEqual([
      'retry',
      'empty',
      'full',
      'part',
    ]);
    for (const item of player.screen.summary!) {
      expect(item.fits.trim().length).toBeGreaterThan(0);
    }
  });

  it('matches the complete hand-derived 8-combination truth table in free play with a non-empty explanation for each', () => {
    const asset = readOwlSearchAsset();
    const player = playOwlSearch();
    playOwlToFree(player);

    const factIds = ['search', 'found', 'reply_size'] as const;
    for (const expected of OWL_HAND_DERIVED_TRUTH_TABLE) {
      // Pure evaluator agrees with hand-derived table
      const row = findBestAnswer(asset.lab, expected.facts);
      expect(row.best).toBe(expected.best);
      expect(row.why.trim().length).toBeGreaterThan(0);

      // Move live free-play state to this exact combination via switch_fact
      const diffs = factIds.filter((id) => player.screen.facts?.[id].state !== expected.facts[id]);
      if (diffs.length === 0) {
        const flipped: FactState = expected.facts.search === 'start' ? 'other' : 'start';
        player.act({ type: 'switch_fact', factId: 'search', to: flipped });
        player.act({ type: 'switch_fact', factId: 'search', to: expected.facts.search });
      } else {
        for (const id of diffs) {
          player.act({ type: 'switch_fact', factId: id, to: expected.facts[id] });
        }
      }

      expect(player.completed).toBe(true);
      expect(player.screen.phase).toBe('free');
      expect(player.screen.facts?.search.state).toBe(expected.facts.search);
      expect(player.screen.facts?.found.state).toBe(expected.facts.found);
      expect(player.screen.facts?.reply_size.state).toBe(expected.facts.reply_size);
      expect(player.screen.bestAnswerId).toBe(expected.best);
      expect(player.screen.reply?.tone).toBe('neutral');
      expect(player.screen.reply?.text.trim().length).toBeGreaterThan(0);
    }
  });

  it('reset returns cleanly to the opening "find" state from every phase', () => {
    const assertOpeningState = (player: FactPlayer) => {
      expect(player.completed).toBe(false);
      expect(player.draft).toEqual({});
      expect(player.screen.phase).toBe('find');
      expect(player.screen.task).toBe('Click the sentence that decides.');
      expect(player.screen.facts).toBeNull();
      expect(player.screen.summary).toBeNull();
      expect(player.screen.reply).toBeNull();
      expect(player.screen.clickedSentenceId).toBeNull();
      expect(player.screen.pickedAnswerId).toBeNull();
      expect(player.screen.solved).toBe(false);
      expect(player.screen.round).toBeNull();
      expect(player.screen.roundStart).toBeNull();
      expect(player.screen.bestAnswerId).toBe('retry');
    };

    // From find (after wrong click)
    const fromFind = playOwlSearch();
    fromFind.act({ type: 'click_sentence', sentenceId: 'reader' });
    fromFind.act({ type: 'reset' });
    assertOpeningState(fromFind);

    // From switch round
    const fromSwitch = playOwlSearch();
    fromSwitch.act({ type: 'click_sentence', sentenceId: 'search' });
    fromSwitch.act({ type: 'next' });
    fromSwitch.act({ type: 'switch_fact', factId: 'found', to: 'other' });
    fromSwitch.act({ type: 'reset' });
    assertOpeningState(fromSwitch);

    // From trick round
    const fromTrick = enterOwlTrickRound();
    fromTrick.act({ type: 'reset' });
    assertOpeningState(fromTrick);

    // From free play
    const fromFree = playOwlSearch();
    playOwlToFree(fromFree);
    expect(fromFree.completed).toBe(true);
    fromFree.act({ type: 'reset' });
    assertOpeningState(fromFree);
  });

  it('produces plain-word tutorSummary <= 3,200 chars with zero internal IDs across all 4 phases', () => {
    const asset = readOwlSearchAsset();
    const internalIds = [
      OWL_SEARCH_ASSET_ID,
      'reader',
      'action',
      'search',
      'found',
      'reply_size',
      'retry',
      'empty',
      'full',
      'part',
    ];
    const forbiddenFieldNames = [
      'roundIndex',
      'bestAnswerId',
      'clickedSentenceId',
      'pickedAnswerId',
      'sentenceId',
      'factId',
      'answerId',
    ];

    const assertCleanTutorSummary = (summary: Record<string, unknown>) => {
      const json = JSON.stringify(summary);
      expect(json.length).toBeLessThanOrEqual(3200);
      expect(json).not.toContain(OWL_SEARCH_ASSET_ID);
      expect(json).not.toContain('reply_size');
      for (const id of internalIds) {
        expect(json).not.toContain(`"${id}"`);
      }
      for (const field of forbiddenFieldNames) {
        expect(json).not.toContain(field);
      }
    };

    // 1. find (opening state via engine summarizeLabForTutor)
    const openState = openLab('what_if_lab', asset.lab);
    const findSummary = summarizeLabForTutor(
      'what_if_lab',
      openState as unknown as Record<string, unknown>
    );
    assertCleanTutorSummary(findSummary);
    expect(findSummary).toMatchObject({
      task: 'Click the sentence that decides.',
      stage: 'Find the deciding sentence',
      bestAnswerNow: 'A: An error that can be tried again',
      completed: false,
    });
    expect(findSummary).not.toHaveProperty('switchableFacts');
    expect(JSON.stringify(findSummary)).not.toContain(OWL_EXPECTED_FACT_TEXTS.search.other);
    expect(JSON.stringify(findSummary)).not.toContain(OWL_EXPECTED_FACT_TEXTS.found.other);
    expect(JSON.stringify(findSummary)).not.toContain(OWL_EXPECTED_FACT_TEXTS.reply_size.other);

    // 2. switch (Round 1 after wrong switch)
    const player = playOwlSearch();
    player.act({ type: 'click_sentence', sentenceId: 'search' });
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'found', to: 'other' });
    const switchSummary = summarizeChangeAFactForTutor({
      screen: player.screen,
      draft: {},
      completed: false,
    });
    assertCleanTutorSummary(switchSummary);
    expect(switchSummary).toMatchObject({
      stage: 'Round 1: change one fact',
      bestAnswerNow: 'A: An error that can be tried again',
    });
    expect(switchSummary.switchableFacts).toEqual([
      {
        current: OWL_EXPECTED_FACT_TEXTS.search.start,
        alternative: OWL_EXPECTED_FACT_TEXTS.search.other,
      },
      {
        current: OWL_EXPECTED_FACT_TEXTS.found.other,
        alternative: OWL_EXPECTED_FACT_TEXTS.found.start,
      },
      {
        current: OWL_EXPECTED_FACT_TEXTS.reply_size.start,
        alternative: OWL_EXPECTED_FACT_TEXTS.reply_size.other,
      },
    ]);

    // 3. trick (before pick hides best answer; after wrong pick reveals both)
    player.act({ type: 'switch_fact', factId: 'search', to: 'other' });
    player.act({ type: 'next' });
    const trickBefore = summarizeChangeAFactForTutor({
      screen: player.screen,
      draft: {},
      completed: false,
    });
    assertCleanTutorSummary(trickBefore);
    expect(trickBefore).toMatchObject({
      stage: 'Round 2: pick the best answer',
      bestAnswerNow: 'Hidden until an answer is picked',
    });

    player.act({ type: 'pick_answer', answerId: 'full' });
    const trickAfter = summarizeChangeAFactForTutor({
      screen: player.screen,
      draft: {},
      completed: false,
    });
    assertCleanTutorSummary(trickAfter);
    expect(trickAfter).toMatchObject({
      bestAnswerNow: 'B: A success with an empty list',
      pickedAnswer: 'C: A success with the full list',
      readyForNextQuestion: true,
    });

    // 4. free (all rounds finished)
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'found', to: 'other' });
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'reply_size', to: 'start' });
    const freeSummary = summarizeChangeAFactForTutor({
      screen: player.screen,
      draft: {},
      completed: true,
    });
    assertCleanTutorSummary(freeSummary);
    expect(freeSummary).toMatchObject({
      stage: 'All rounds finished; free exploration',
      bestAnswerNow:
        'D: A success with the first 50, the full count and how to get the rest',
    });
    expect(Array.isArray(freeSummary.whenEachAnswerFits)).toBe(true);
    expect(freeSummary.whenEachAnswerFits as string[]).toHaveLength(4);
  });

  it('passes runWidgetAssetQaDryRun with zero errors and covers all 8 combinations', () => {
    const qa = runWidgetAssetQaDryRun(readOwlSearchAsset());
    expect(qa.ok).toBe(true);
    expect(qa.errors).toEqual([]);
    expect(qa.rpcExecuted).toEqual(
      expect.arrayContaining([
        'runWhatIfLab:open',
        'runWhatIfLab:find:reader',
        'runWhatIfLab:find:action',
        'runWhatIfLab:find:search',
        'runWhatIfLab:find:found',
        'runWhatIfLab:find:reply_size',
        'runWhatIfLab:round_0:wrong:found',
        'runWhatIfLab:round_0:wrong:reply_size',
        'runWhatIfLab:round_0:revert:reply_size',
        'runWhatIfLab:round_0:solve:search',
        'runWhatIfLab:round_1:trick:right:empty',
        'runWhatIfLab:round_1:trick:wrong:retry',
        'runWhatIfLab:round_2:solve:found',
        'runWhatIfLab:round_3:solve:reply_size',
        'runWhatIfLab:free:search=start,found=start,reply_size=start',
        'runWhatIfLab:free:search=start,found=start,reply_size=other',
        'runWhatIfLab:free:search=start,found=other,reply_size=start',
        'runWhatIfLab:free:search=start,found=other,reply_size=other',
        'runWhatIfLab:free:search=other,found=start,reply_size=start',
        'runWhatIfLab:free:search=other,found=start,reply_size=other',
        'runWhatIfLab:free:search=other,found=other,reply_size=start',
        'runWhatIfLab:free:search=other,found=other,reply_size=other',
        'runWhatIfLab:reset',
      ])
    );
  });
});
