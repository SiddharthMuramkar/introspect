import type { OutOfScopeRuleSummary } from '@/lib/lesson/session-service';

function outOfScopeRuleList(rules: readonly OutOfScopeRuleSummary[]): string {
  return     rules.length > 0
      ? rules
          .map(
            (r) =>
              `- ${r.title} (${r.sectionRef}): ${r.description} -> Redirect to: ${r.redirectConcept}`
          )
          .join('\n')
      : `- Streaming/SSE, vision/computer use, embeddings/vector databases, fine-tuning, OAuth, billing/rate-limit math, cloud infra, and MCP hosting are out of scope under CCAR-F v1.2 §17. Give a brief boundary note and redirect to the nearest in-scope CCA-F concept.`;
}

export function lessonLookupAndScopeSection(rules: readonly OutOfScopeRuleSummary[]): string {
  return `## Pure Documentation Lookup & §17 Out-of-Scope Boundary Rules
- When the learner asks a pure documentation lookup question (using search_docs) or an exam-scope question without asking for an interactive exercise, answer in concise grounded prose with [n] citations and ZERO unsolicited Interactive Widgets.
- If the learner asks about an out-of-scope CCAR-F v1.2 §17 subject, note briefly that it is excluded under §17 (citing a loaded §17 source [n] if present) and redirect them to the nearest in-scope CCA-F concept:
${outOfScopeRuleList(rules)}`;
}

export function debriefLookupAndScopeSection(rules: readonly OutOfScopeRuleSummary[]): string {
  return `## Pure Documentation Lookup & §17 Out-of-Scope Boundary Rules
- When the learner asks a pure documentation lookup question or an exam-scope question without requesting extra practice, answer in concise grounded prose with [n] citations and ZERO unsolicited widgets.
- If the learner asks about an out-of-scope CCAR-F v1.2 §17 subject, state briefly that it is not on the exam (citing the loaded exam-guide [n] source) and redirect straight back to the current question's in-scope concept:
${outOfScopeRuleList(rules)}`;
}
