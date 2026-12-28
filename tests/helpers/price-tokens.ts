/**
 * "token" as a price or a quota. As a piece of text or a measure of size the word is allowed (#138).
 */
export const TOKENS_AS_COST_RE =
  /\b(?:\$0|0)\s+tokens?\b|\btokens?\s+(?:cost|burn|used|spent|billed|per\s+turn|quota|budget)\b|\btoken\s+(?:cost|burn|quota|budget|limit|usage)\b/i;
