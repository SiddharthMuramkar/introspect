import { z } from 'zod';
import { BuildLabSchema } from './request-lab/build/schema';
import { OrderLabSchema } from './request-lab/order/schema';
import { SizeLabSchema } from './request-lab/size/schema';
import { TurnsLabSchema } from './request-lab/turns/schema';
import { ChangeAFactLabSchema } from './what-if-lab/change-a-fact/schema';
import { GuessAndRunLabSchema } from './what-if-lab/guess-and-run/schema';

/** Forms of the Request Lab: `lab.form` in content picks one. */
export const RequestLabSchema = z.discriminatedUnion('form', [
  TurnsLabSchema,
  BuildLabSchema,
  SizeLabSchema,
  OrderLabSchema,
]);

/** Forms of the What-if Lab. */
export const WhatIfLabSchema = z.discriminatedUnion('form', [
  GuessAndRunLabSchema,
  ChangeAFactLabSchema,
]);

export type RequestLab = z.infer<typeof RequestLabSchema>;
export type WhatIfLab = z.infer<typeof WhatIfLabSchema>;

/** Id-only keys in lab content. Every other text in a lab is shown to the Learner. */
export const LAB_ID_KEYS: ReadonlySet<string> = new Set([
  'form',
  'type',
  'id',
  'when',
  'start',
  'first_reply',
  'next_reply',
  'orders',
  'from_cache',
  'best',
  'target',
  'switches',
]);

/**
 * Every text of a lab that a Learner can read, with its place in the content. The Section 17 scan
 * uses it, so a new field is scanned without anyone listing it.
 */
export function collectLabTexts(lab: unknown): Array<{ field: string; text: string }> {
  const texts: Array<{ field: string; text: string }> = [];
  const walk = (node: unknown, field: string, freeTextMap = false): void => {
    if (typeof node === 'string') {
      texts.push({ field, text: node });
    } else if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, `${field}[${i}]`, false));
    } else if (typeof node === 'object' && node !== null) {
      const isTableRow = 'outcome' in node;
      for (const [key, value] of Object.entries(node)) {
        if (freeTextMap) {
          walk(value, `${field}.${key}`, false);
          continue;
        }
        // In a table row `pieces` is a list of ids. Elsewhere it holds the pieces themselves.
        if (LAB_ID_KEYS.has(key) || (key === 'pieces' && isTableRow)) continue;
        // `rounds[].replies` in `change_a_fact` maps fact IDs to learner-facing sentences;
        // never skip its values even when a fact ID matches a key in LAB_ID_KEYS.
        const isFreeTextMap =
          key === 'replies' &&
          typeof value === 'object' &&
          value !== null &&
          !Array.isArray(value);
        walk(value, `${field}.${key}`, isFreeTextMap);
      }
    }
  };
  walk(lab, 'lab', false);
  return texts;
}
