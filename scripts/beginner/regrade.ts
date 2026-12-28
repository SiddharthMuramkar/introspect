import { readdirSync } from 'node:fs';
import { sha256 } from '../lib/eval-run';
import { readGrades, readItems, type Grade } from './saved-run';

/** A second model grades a sample again, without the first grades. It has to agree on 17 of 20. */

export const MIN_AGREEMENT = 17 / 20;

export const regradeFile = (model: string) => `regrade-${model}.jsonl`;

/**
 * Half of the sample was called right and half was not. The choice depends only on the ids, so a
 * restart takes the same replies. The 100 questions go first; other replies only fill gaps.
 */
export async function pickSample(dir: string, size: number): Promise<string[]> {
  if (!Number.isInteger(size) || size < 2 || size % 2) throw new Error('--regrade needs an even number, such as 20.');
  const items = await readItems(dir);
  const grades = await readGrades(dir);
  const mixed = items
    .map((item) => ({ id: item.itemId, later: item.part === 'question' ? 0 : 1, order: sha256(item.itemId), grade: grades.get(item.itemId) }))
    .filter(({ grade }) => grade && !grade.failed && grade.graderModel !== 'none')
    .sort((a, b) => a.later - b.later || a.order.localeCompare(b.order));
  const take = (right: boolean) => {
    const ids = mixed.filter(({ grade }) => ((grade as Grade).right === 'right') === right).map(({ id }) => id);
    if (ids.length < size / 2) {
      throw new Error(`Only ${ids.length} replies were graded ${right ? 'right' : 'not right'}, and the sample needs ${size / 2}.`);
    }
    return ids.slice(0, size / 2);
  };
  return [...take(true), ...take(false)];
}

export interface Agreement {
  model: string;
  agreed: number;
  of: number;
  enough: boolean;
  /** The first and second grade where they differ, with the second grader's reason. */
  different: Array<{ itemId: string; first: string; second: string; reason: string }>;
}

export async function readAgreement(dir: string, model: string): Promise<Agreement> {
  const first = await readGrades(dir);
  const pairs = [...(await readGrades(dir, regradeFile(model))).values()].flatMap((second) => {
    const before = first.get(second.itemId);
    // Both graders must have seen the same text under the same instructions.
    const same = before?.inputHash === second.inputHash && before.graderHash === second.graderHash;
    return before && same && !before.failed && !second.failed ? [{ before, second }] : [];
  });
  const different = pairs
    .filter(({ before, second }) => before.right !== second.right)
    .map(({ before, second }) => ({
      itemId: before.itemId, first: before.right, second: second.right, reason: second.reasons.right,
    }));
  const agreed = pairs.length - different.length;
  return { model, agreed, of: pairs.length, enough: pairs.length > 0 && agreed / pairs.length >= MIN_AGREEMENT, different };
}

export async function readAgreements(dir: string): Promise<Agreement[]> {
  const models = readdirSync(dir).flatMap((name) => /^regrade-(.+)\.jsonl$/.exec(name)?.[1] ?? []);
  return Promise.all(models.map((model) => readAgreement(dir, model)));
}
