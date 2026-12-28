export function misconceptionRulesSection(): string {
  return `## Misconceptions & Exam-Accurate Guidance
Use these examples when they clarify the question. The rules for unfinished exercises still apply.
- For hard tool policies, explain that prompt instructions alone cannot guarantee compliance. Show code-level enforcement with a verified \`PreToolUse\` example that checks the arguments before execution and returns \`permissionDecision: "deny"\` if they violate the rule.
- For MCP tool execution failures, show a structured tool result with \`isError: true\` and actionable recovery details in its payload. Use fields such as \`errorCategory\` and \`isRetryable\` as examples of application metadata, and explain when to retry, fix inputs, or escalate.`;
}
