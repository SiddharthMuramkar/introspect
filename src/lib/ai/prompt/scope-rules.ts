import type { OutOfScopeRuleSummary } from '@/lib/lesson/session-service';
import { resolvePromptExamMeta, type PromptExamInput } from './exam-prompt-meta';

function legacyCcarFOutOfScopeRuleList(rules: readonly OutOfScopeRuleSummary[]): string {
  return rules.length > 0
    ? rules
        .map(
          (r) =>
            `- ${r.title} (${r.sectionRef}): ${r.description} -> Redirect to: ${r.redirectConcept}`
        )
        .join('\n')
    : `- Streaming/SSE, vision/computer use, embeddings/vector databases, fine-tuning, OAuth, billing/rate-limit math, cloud infra, and MCP hosting are out of scope under CCAR-F v1.2 §17. Give a brief boundary note and redirect to the nearest in-scope CCA-F concept.`;
}

function activeExamOutOfScopeRuleList(rules: readonly OutOfScopeRuleSummary[]): string {
  return rules
    .map((r) => {
      const ref = r.sectionRef.trim();
      const refSuffix = ref ? ` (${ref})` : '';
      const redirect = r.redirectConcept.trim();
      return redirect
        ? `- ${r.title}${refSuffix}: ${r.description} -> Redirect to: ${redirect}`
        : `- ${r.title}${refSuffix}: ${r.description}`;
    })
    .join('\n');
}

export function lessonLookupAndScopeSection(
  rules: readonly OutOfScopeRuleSummary[],
  options?: { exam?: PromptExamInput | null }
): string {
  const meta = resolvePromptExamMeta(options?.exam);
  if (meta.isCcarF) {
    return `## Pure Documentation Lookup & §17 Out-of-Scope Boundary Rules
- When the learner asks a pure documentation lookup question (using search_docs) or an exam-scope question without asking for an interactive exercise, answer in concise prose with ZERO unsolicited Interactive Widgets.
- If the learner asks about an out-of-scope CCAR-F v1.2 §17 subject, note briefly that it is excluded under §17 (with its [n] when a source states that) and redirect them to the nearest in-scope CCA-F concept:
${legacyCcarFOutOfScopeRuleList(rules)}`;
  }

  if (rules.length === 0) {
    return `## Pure Documentation Lookup
- When the learner asks a pure documentation lookup question (using search_docs) or an exam-scope question without asking for an interactive exercise, answer in concise prose with ZERO unsolicited Interactive Widgets.`;
  }

  return `## Pure Documentation Lookup & Out-of-Scope Boundary Rules
- When the learner asks a pure documentation lookup question (using search_docs) or an exam-scope question without asking for an interactive exercise, answer in concise prose with ZERO unsolicited Interactive Widgets.
- If the learner asks about an out-of-scope ${meta.blueprintLabel} subject, note briefly that it is excluded from ${meta.fullName} (with its [n] when a source states that) and redirect them to the nearest in-scope ${meta.uppercaseCode} concept:
${activeExamOutOfScopeRuleList(rules)}`;
}

export function debriefLookupAndScopeSection(
  rules: readonly OutOfScopeRuleSummary[],
  options?: { exam?: PromptExamInput | null }
): string {
  const meta = resolvePromptExamMeta(options?.exam);
  if (meta.isCcarF) {
    return `## Pure Documentation Lookup & §17 Out-of-Scope Boundary Rules
- When the learner asks a pure documentation lookup question or an exam-scope question without requesting extra practice, answer in concise prose with ZERO unsolicited widgets.
- If the learner asks about an out-of-scope CCAR-F v1.2 §17 subject, state briefly that it is not on the exam (with its [n] when a source states that) and redirect straight back to the current question's in-scope concept:
${legacyCcarFOutOfScopeRuleList(rules)}`;
  }

  if (rules.length === 0) {
    return `## Pure Documentation Lookup
- When the learner asks a pure documentation lookup question or an exam-scope question without requesting extra practice, answer in concise prose with ZERO unsolicited widgets.`;
  }

  return `## Pure Documentation Lookup & Out-of-Scope Boundary Rules
- When the learner asks a pure documentation lookup question or an exam-scope question without requesting extra practice, answer in concise prose with ZERO unsolicited widgets.
- If the learner asks about an out-of-scope ${meta.blueprintLabel} subject, state briefly that it is not on the exam (with its [n] when a source states that) and redirect straight back to the current question's in-scope concept:
${activeExamOutOfScopeRuleList(rules)}`;
}

export function recallOutOfScopeSection(
  rules: readonly OutOfScopeRuleSummary[],
  options?: { exam?: PromptExamInput | null }
): string {
  const meta = resolvePromptExamMeta(options?.exam);
  if (meta.isCcarF || rules.length === 0) {
    return '';
  }

  return `## Out-of-Scope Boundary Rules
- If the learner asks about an out-of-scope ${meta.blueprintLabel} subject, state briefly that it is not on the exam (with its [n] when a source states that) and redirect back to the current review question's in-scope concept (do not promise interactive widgets):
${activeExamOutOfScopeRuleList(rules)}`;
}
