import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import type { BuildLab } from '@/lib/labs/request-lab/build/schema';
import type { BuildAction, BuildDraft, BuildScreen } from '@/lib/labs/request-lab/build/types';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { listPieceOrders } from '@/lib/labs/shared/orders';
import type { LabAsset } from './lab-samples';

/** Lesson `ccdvf-build-a-request`, Step 2 (#233): every order of the four pieces. */

const ASSET = WidgetAssetSchema.parse(
  parseYaml(
    fs.readFileSync(
      path.resolve(
        process.cwd(),
        'content/courses/ccdv-f/assets/ccdvf-requests/ccdvf_request_photo_lab.yaml'
      ),
      'utf8'
    )
  )
) as LabAsset;
const [ROUND] = (ASSET.lab as BuildLab).rounds;

interface Block {
  type: string;
  text?: string;
  source?: { type: string; media_type?: string; data?: string };
}
const BLOCKS = new Map(ROUND.pieces.map((p) => [p.id, JSON.parse(p.code) as Block]));
const ORDERS = listPieceOrders(ROUND.pieces.map((p) => p.id));

const play = () =>
  createLabPlayer(ASSET) as unknown as LabPlayer<BuildScreen, BuildDraft, BuildAction>;

/** What the API or Claude does with this message, by the rules of the official pages. */
function expectedOutcome(order: readonly string[]): { type: string; says: RegExp; why: RegExp } {
  const blocks = order.map((id) => BLOCKS.get(id)!);
  const broken = blocks.findIndex((b) => b.source?.type === 'base64' && !b.source.media_type);
  const photo = blocks.findIndex((b) => b.type === 'image');
  const question = blocks.findIndex((b) => b.text?.includes('What is eating'));
  const address = blocks.some((b) => b.text?.startsWith('https://'));

  if (broken >= 0) {
    return {
      type: 'error',
      says: new RegExp(`^400 invalid_request_error .*messages\\.2\\.content\\.${broken}$`),
      why: /what kind of picture/,
    };
  }
  if (photo < 0) {
    return address
      ? { type: 'reply', says: /only see a web address/, why: /no picture to look at/ }
      : { type: 'reply', says: /send me a photo/, why: /no photo in the message/ };
  }
  if (question < 0) {
    return { type: 'reply', says: /What would you like to know/, why: /question isn't in/ };
  }
  if (photo < question && !address) {
    return { type: 'done', says: /caterpillars/, why: /before the question/ };
  }
  return {
    type: 'reply',
    says: /caterpillars/,
    why:
      photo < question ? /added nothing\. Claude looked/ : address ? /added nothing\. The docs also/ : /the photo first/,
  };
}

describe('Send a picture with the question: all 64 orders (#233)', () => {
  it('opens empty after two messages, and the labels do not name what is missing', () => {
    const { screen, draft, completed } = play();
    expect(draft).toEqual({ pieces: [] });
    expect(completed).toBe(false);
    expect(screen.answer).toBeNull();
    expect(screen.messages.map((m) => (JSON.parse(m.code) as { role: string }).role)).toEqual([
      'user',
      'assistant',
    ]);
    expect(screen.pieces).toHaveLength(4);
    for (const piece of screen.pieces) {
      expect(piece.label).not.toMatch(/missing|without|wrong|broken|\bno\b/i);
    }
  });

  it('has two base64 photos that differ only in media_type', () => {
    const photos = [...BLOCKS.values()].filter((b) => b.type === 'image');
    expect(photos).toHaveLength(2);
    expect(photos.map((p) => p.source?.type)).toEqual(['base64', 'base64']);
    expect(new Set(photos.map((p) => p.source?.data)).size).toBe(1);
    expect(photos.map((p) => p.source?.media_type)).toEqual([undefined, 'image/jpeg']);
  });

  it('covers 64 orders, and only one of them finishes the lab', () => {
    expect(ORDERS).toHaveLength(64);
    const types = ORDERS.map((order) => expectedOutcome(order).type);
    expect(types.filter((t) => t === 'error')).toHaveLength(49);
    expect(types.filter((t) => t === 'reply')).toHaveLength(14);
    expect(types.filter((t) => t === 'done')).toHaveLength(1);
  });

  it.each(ORDERS.map((order) => [order.join(' + '), order] as const))('%s', (_name, order) => {
    const player = play();
    player.act({ type: 'send' }, { pieces: [...order] });
    const { answer, finished } = player.screen;
    const expected = expectedOutcome(order);

    expect(answer?.type).toBe(expected.type);
    expect(answer?.code).not.toContain('{position:');
    const says =
      expected.type === 'error'
        ? answer!.code
        : (JSON.parse(answer!.code) as { content: Block[] }).content[0].text;
    expect(says).toMatch(expected.says);
    expect(answer?.why).toMatch(expected.why);
    expect(finished).toBe(expected.type === 'done');
    expect(player.completed).toBe(expected.type === 'done');
  });
});
