/**
 * App-running-cost, billing, and quota token phrasing banned across Lesson, widget, and syllabus
 * copy (#138, #202).
 *
 * Claude API token economics (`token budget`, `token usage`, `token limit`, `token cost`,
 * `tokens cost`, `tokens used`, `tokens per request`, `tokens per turn`, `completion token`,
 * `completion tokens`, and parenthetical counts like `(12,000 tokens)`) are allowed in Lesson,
 * widget, and syllabus YAML so courses can teach API sizing and cost tradeoffs. App UI chrome and
 * learner-facing UI libraries keep the stricter default rule in `learner-copy-scanner.ts`.
 */
export const TOKENS_AS_COST_RE =
  /(?:(?<!\w)\$0|(?<![\w.])0)\s+tokens?\b|\btokens?\s+(?:burn|spent|billed|quota)\b|\b(?:burn|quota|billed)\s+tokens?\b/i;
