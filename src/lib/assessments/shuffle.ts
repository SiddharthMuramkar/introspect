import crypto from 'node:crypto';
import type { DisplayLetter } from './types';

export const OPTION_DISPLAY_LETTERS: readonly DisplayLetter[] = ['A', 'B', 'C', 'D'] as const;

/**
 * Cryptographically unbiased Fisher-Yates shuffle returning a new array.
 */
export function cryptoShuffle<T>(items: readonly T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

/**
 * Shuffles an item's options and assigns persisted A–D display letters
 * mapped strictly to opaque option_ids.
 */
export function shuffleOptionsToDisplayLetters<T extends { optionId: string }>(
  options: readonly T[]
): Array<T & { displayLetter: DisplayLetter; displayOrder: number }> {
  if (options.length === 0 || options.length > OPTION_DISPLAY_LETTERS.length) {
    throw new Error(
      `Expected between 1 and ${OPTION_DISPLAY_LETTERS.length} options per item, got ${options.length}`
    );
  }
  const shuffled = cryptoShuffle(options);
  return shuffled.map((opt, index) => ({
    ...opt,
    displayLetter: OPTION_DISPLAY_LETTERS[index],
    displayOrder: index,
  }));
}
