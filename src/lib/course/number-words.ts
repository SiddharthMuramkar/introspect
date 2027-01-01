const ONES_WORDS = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
] as const;

const TENS_WORDS = [
  '',
  '',
  'twenty',
  'thirty',
  'forty',
  'fifty',
  'sixty',
  'seventy',
  'eighty',
  'ninety',
] as const;

/**
 * General English number-to-word helper (`0`–`99`), falling back to digits for
 * values outside `[0, 99]` or non-integers.
 */
export function numberToWord(
  value: number,
  options?: { capitalize?: boolean }
): string {
  if (!Number.isInteger(value) || value < 0 || value >= 100) {
    return String(value);
  }
  let word: string;
  if (value < 20) {
    word = ONES_WORDS[value];
  } else {
    const tens = Math.floor(value / 10);
    const ones = value % 10;
    word = ones === 0 ? TENS_WORDS[tens] : `${TENS_WORDS[tens]}-${ONES_WORDS[ones]}`;
  }
  if (options?.capitalize) {
    return word.charAt(0).toUpperCase() + word.slice(1);
  }
  return word;
}

/**
 * Formats the verified exam languages sentence for About the exam delivery logistics.
 * Returns `null` when no languages are verified so the sentence is omitted completely.
 */
export function formatVerifiedLanguagesSentence(
  languages: readonly string[] | null | undefined
): string | null {
  if (!languages || languages.length === 0) return null;
  const cleaned = languages
    .map((lang) => lang.trim())
    .filter((lang) => lang.length > 0);
  if (cleaned.length === 0) return null;
  if (cleaned.length === 1) {
    return `The exam is available in ${cleaned[0]} only.`;
  }
  if (cleaned.length === 2) {
    return `The exam is available in ${cleaned[0]} and ${cleaned[1]} only.`;
  }
  const head = cleaned.slice(0, -1).join(', ');
  const last = cleaned[cleaned.length - 1];
  return `The exam is available in ${head}, and ${last} only.`;
}
