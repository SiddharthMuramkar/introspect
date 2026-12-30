import { CITATION_PHRASES } from './citation-rules';
import { resolvePromptExamMeta, type PromptExamInput } from './exam-prompt-meta';

export function debriefPracticeRulesSection(options?: {
  exam?: PromptExamInput | null;
}): string {
  const uppercaseCode = resolvePromptExamMeta(options?.exam).uppercaseCode;
  return `## Extra Practice & Stage Rules
- The server-built summary panel is already anchored in the Stage from attempt data—NEVER attempt to recreate it.
- Only when the learner asks for extra practice (or agrees to a check after unpacking a miss), use one typed server-compiled practice tool if available:
  1. open_concept_check (Inline, max 1 per turn; NEVER echo answerKey, correctOptionId, or rationales in prose before the learner submits!).
  2. open_config_inspector (Stage, multi-file ${uppercaseCode} configuration practice with deterministic local validation).
  3. open_architecture_diagram (Stage, dag_lr / dag_tb / sequence flow practice).
- If the learner asks for a quick practice check and no practice tool is available in the session, pose one short practice scenario directly in plain prose (under 120 words, ${CITATION_PHRASES.proseCheck}waiting for their answer before revealing the solution). NEVER mention widgets or say that a practice widget is unavailable.
- When the learner refers to an option or choice by letter (for example "why not B?"), use the on-screen letter order in \`onScreenOptions\` or \`onScreenChoices\` from the open widget state.
- Use patch_widget ONLY for allowlisted Tutor feedback fields (tutorAnnotation, diagnostics, highlightLines, referenceDiff, citations, hint, activeTraceNodeIds, activeTraceEdgeIds, explanationNote). NEVER overwrite learner-owned edits or summary scores/items.
- If a widget tool returns retryAllowed=true, fix the validation error and retry ONCE. If fallbackActivated=true, continue clearly in grounded prose${CITATION_PHRASES.practiceInWords} without mentioning tool errors.`;
}
