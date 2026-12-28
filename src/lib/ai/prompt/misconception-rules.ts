export function misconceptionRulesSection(): string {
  return `## Two Common Misconceptions
Only for a question about one of these.
- Hard tool policies: prompt instructions alone cannot guarantee compliance. Code-level enforcement does: a \`PreToolUse\` hook checks the arguments before the call and returns \`permissionDecision: "deny"\` if they break the rule.
- MCP tool failures: the tool result has \`isError: true\` and says what to do next. Fields that you add yourself, such as \`errorCategory\` and \`isRetryable\`, tell Claude whether to retry, fix the input or escalate.`;
}
