import { describe, expect, it } from 'vitest';
import { assertZeroSecretsSerialized } from '@/lib/a2ui/redaction';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { mergeLabDraft, openLab, runLabAction, summarizeLabForTutor } from '@/lib/labs/engine';
import { buildSizeRequest, cleanSizeDraft } from '@/lib/labs/request-lab/size/evaluate';
import type { SizeLab } from '@/lib/labs/request-lab/size/schema';
import { sizeForm } from '@/lib/labs/request-lab/size/server';
import { summarizeSizeForTutor } from '@/lib/labs/request-lab/size/tutor-summary';
import type { SizeAction, SizeDraft, SizeScreen } from '@/lib/labs/request-lab/size/types';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { readLabAsset, type LabAsset } from './lab-samples';

function asSizePlayer(asset: LabAsset): LabPlayer<SizeScreen, SizeDraft, SizeAction> {
  return createLabPlayer(asset) as unknown as LabPlayer<SizeScreen, SizeDraft, SizeAction>;
}

describe('Size form sentSettings state integrity (#12) and Tutor percent share (#120)', () => {
  it('tracks sentSettings across open, send, and reset', () => {
    const asset = readLabAsset('asset_d5_t1_l1_guides_request');
    const player = asSizePlayer(asset);

    expect(player.screen.sentSettings).toBeNull();
    expect(player.screen.reply).toBeNull();

    const sent = { guides: 'index', question: 'heater' };
    player.act({ type: 'send' }, { settings: sent, changed: true });

    expect(player.screen.sentSettings).toEqual(sent);
    expect(player.draft).toEqual({ settings: sent, changed: false });
    expect(player.screen.reply).not.toBeNull();

    player.act({ type: 'reset' });
    expect(player.screen.sentSettings).toBeNull();
    expect(player.screen.reply).toBeNull();
  });

  it('preserves sentSettings on empty/partial PATCH labDraft instead of reverting to startSettings with a stale reply', () => {
    const guidesAsset = readLabAsset('asset_d5_t1_l1_guides_request');
    const guidesPlayer = asSizePlayer(guidesAsset);
    const sentGuides = { guides: 'index', question: 'heater' };
    guidesPlayer.act({ type: 'send' }, { settings: sentGuides, changed: true });

    // Empty / null / undefined draft preserves sentSettings with changed: false.
    for (const emptyRaw of [{}, null, undefined]) {
      expect(cleanSizeDraft(guidesPlayer.screen, emptyRaw)).toEqual({
        settings: sentGuides,
        changed: false,
      });
    }

    // Partial PATCH changing one control inherits omitted controls from sentSettings (not startSettings)
    // and forces changed: true even when changed is omitted or false.
    expect(
      cleanSizeDraft(guidesPlayer.screen, {
        settings: { question: 'tent' },
      })
    ).toEqual({
      settings: { guides: 'index', question: 'tent' },
      changed: true,
    });

    // Partial tick PATCH inherits unticked values from sentSettings (not startSettings's all-true).
    const toolsAsset = readLabAsset('asset_d5_t1_l1_tools_request');
    const toolsPlayer = asSizePlayer(toolsAsset);
    const sentTools = {
      tools: { arrival: true, pool: false, kiosk: false, repair: false },
    };
    toolsPlayer.act({ type: 'send' }, { settings: sentTools, changed: true });

    expect(
      cleanSizeDraft(toolsPlayer.screen, {
        settings: { tools: { pool: true } },
        changed: false,
      })
    ).toEqual({
      settings: { tools: { arrival: true, pool: true, kiosk: false, repair: false } },
      changed: true,
    });

    // Partial tick PATCH that matches sentSettings keeps changed: false.
    expect(
      cleanSizeDraft(toolsPlayer.screen, {
        settings: { tools: { arrival: true } },
        changed: false,
      })
    ).toEqual({
      settings: sentTools,
      changed: false,
    });
  });

  it('forces changed: true on spoofed changed: false with mutated settings while preserving explicit changed: true', () => {
    const asset = readLabAsset('asset_d5_t1_l1_guides_request');
    const lab = asset.lab as SizeLab;
    const opened = openLab('request_lab', lab);
    const sentSettings = { guides: 'index', question: 'heater' };

    const afterSend = runLabAction({
      kind: 'request_lab',
      state: opened as unknown as Record<string, unknown>,
      secrets: { lab },
      args: {
        action: { type: 'send' },
        labDraft: { settings: sentSettings, changed: true },
        actionCount: 0,
      },
      submissionId: 'sub_send',
    });

    const screen = afterSend.lab.screen as unknown as SizeScreen;
    expect(screen.sentSettings).toEqual(sentSettings);

    // Spoofed changed: false with mutated settings is forced to changed: true.
    expect(
      cleanSizeDraft(screen, {
        settings: { guides: 'all', question: 'heater' },
        changed: false,
      })
    ).toEqual({
      settings: { guides: 'all', question: 'heater' },
      changed: true,
    });

    // Through engine mergeLabDraft as well.
    expect(
      mergeLabDraft('request_lab', afterSend as unknown as Record<string, unknown>, {
        settings: { guides: 'none' },
        changed: false,
      })
    ).toEqual({
      settings: { guides: 'none', question: 'heater' },
      changed: true,
    });

    // Explicit { settings: sameAsSent, changed: true } still hides the reply.
    expect(
      cleanSizeDraft(screen, {
        settings: sentSettings,
        changed: true,
      })
    ).toEqual({
      settings: sentSettings,
      changed: true,
    });

    // Persisted legacy surface without sentSettings remains compatible.
    const legacyScreen: SizeScreen = {
      goal: screen.goal,
      controls: screen.controls,
      limitTokens: screen.limitTokens,
      parts: screen.parts,
      reply: screen.reply,
    };
    expect(
      cleanSizeDraft(legacyScreen, {
        settings: { guides: 'all', question: 'tent' },
        changed: false,
      })
    ).toEqual({
      settings: { guides: 'all', question: 'tent' },
      changed: false,
    });
    expect(
      cleanSizeDraft(legacyScreen, {
        settings: { guides: 'all', question: 'tent' },
        changed: true,
      })
    ).toEqual({
      settings: { guides: 'all', question: 'tent' },
      changed: true,
    });
  });

  it('buildSizeRequest drops reply.addedParts when settings mismatch sentSettings even if changed is false', () => {
    const asset = readLabAsset('asset_d5_t1_l1_guides_request');
    const player = asSizePlayer(asset);
    const sent = { guides: 'index', question: 'heater' };

    player.act({ type: 'send' }, { settings: sent, changed: true });
    expect(player.screen.reply?.addedParts.map((p) => p.id)).toEqual(['guide_call', 'guide_text']);

    // Matching settings + changed: false includes addedParts (+3,500 -> 6,100).
    const matchingReq = buildSizeRequest(player.screen, { settings: sent, changed: false });
    expect(matchingReq.parts.map((p) => p.id)).toContain('guide_call');
    expect(matchingReq.parts.map((p) => p.id)).toContain('guide_text');
    expect(matchingReq.totalTokens).toBe(6_100);

    // Mismatched settings with spoofed changed: false MUST drop addedParts.
    const switchedQuestionReq = buildSizeRequest(player.screen, {
      settings: { guides: 'index', question: 'tent' },
      changed: false,
    });
    expect(switchedQuestionReq.parts.map((p) => p.id)).toEqual([
      'tools',
      'core_rules',
      'guide_index',
      'guest_tent',
    ]);
    expect(switchedQuestionReq.totalTokens).toBe(2_600);

    const switchedGuidesReq = buildSizeRequest(player.screen, {
      settings: { guides: 'all', question: 'heater' },
      changed: false,
    });
    expect(switchedGuidesReq.parts.map((p) => p.id)).toEqual([
      'core_rules',
      'all_guides',
      'guest_heater',
    ]);
    expect(switchedGuidesReq.totalTokens).toBe(41_600);
  });

  it('summarizeSizeForTutor hides stale replies on mismatch and preserves sentSettings on empty draft', () => {
    const asset = readLabAsset('asset_d5_t1_l1_guides_request');
    const lab = asset.lab as SizeLab;
    const opened = openLab('request_lab', lab);
    const sent = { guides: 'index', question: 'heater' };

    const afterSend = runLabAction({
      kind: 'request_lab',
      state: opened as unknown as Record<string, unknown>,
      secrets: { lab },
      args: {
        action: { type: 'send' },
        labDraft: { settings: sent, changed: true },
        actionCount: 0,
      },
      submissionId: 'sub_summary',
    });
    const screen = afterSend.lab.screen as unknown as SizeScreen;

    // Spoofed changed: false with mutated settings hides stale reply and drops addedParts.
    const mismatched = summarizeSizeForTutor({
      screen,
      draft: { settings: { guides: 'all', question: 'heater' }, changed: false },
      completed: false,
    });
    expect(mismatched.reply).toBeNull();
    expect(mismatched.status).toMatch(/changed after the last send/i);
    expect(mismatched.size).toBe('About 41,600 of 200,000 tokens (about 21%)');
    expect(mismatched.percentOfLimit).toBe(21);
    expect(JSON.stringify(mismatched)).not.toContain('Heater guide');

    // Corrupted/missing labDraft on persisted surface preserves sentSettings and matching reply.
    const recovered = summarizeLabForTutor('request_lab', {
      ...afterSend,
      labDraft: {},
    });
    expect(recovered.reply).not.toBeNull();
    expect(recovered.size).toBe('About 6,100 of 200,000 tokens (about 3%)');
    expect(recovered.percentOfLimit).toBe(3);
  });

  it('includes exact percentOfLimit and percentage in size string without leaking IDs (#120)', () => {
    const toolsAsset = readLabAsset('asset_d5_t1_l1_tools_request');
    const toolsPlayer = asSizePlayer(toolsAsset);
    const toolsSummary = summarizeSizeForTutor({
      screen: toolsPlayer.screen,
      draft: toolsPlayer.draft,
      completed: false,
    });

    assertZeroSecretsSerialized(toolsSummary, 'size-tools-percent');
    expect(toolsSummary.percentOfLimit).toBe(26);
    expect(toolsSummary.size).toBe('About 52,000 of 200,000 tokens (about 26%)');
    expect(JSON.stringify({ ...toolsSummary, completed: false }).length).toBeLessThanOrEqual(3_200);

    const pitchesAsset = readLabAsset('asset_d5_t1_l1_pitches_request');
    const pitchesPlayer = asSizePlayer(pitchesAsset);
    const pitchesSummary = summarizeSizeForTutor({
      screen: pitchesPlayer.screen,
      draft: pitchesPlayer.draft,
      completed: false,
    });

    assertZeroSecretsSerialized(pitchesSummary, 'size-pitches-percent');
    expect(pitchesSummary.percentOfLimit).toBe(19);
    expect(pitchesSummary.size).toBe('About 37,600 of 200,000 tokens (about 19%)');
    expect(JSON.stringify({ ...pitchesSummary, completed: false }).length).toBeLessThanOrEqual(
      3_200
    );

    // dryRun passes with zero problems on real size assets including sentSettings checks.
    for (const assetId of [
      'asset_d5_t1_l1_tools_request',
      'asset_d5_t1_l1_guides_request',
      'asset_d5_t1_l1_pitches_request',
    ] as const) {
      const asset = readLabAsset(assetId);
      const dry = sizeForm.dryRun(asset.lab as SizeLab, () => asSizePlayer(asset));
      expect(dry.problems, `${assetId}: ${dry.problems.join('; ')}`).toEqual([]);
    }
  });
});
