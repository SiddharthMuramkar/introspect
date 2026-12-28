/** Text cleaning shared by all prompt sections. */

export const SPOOFED_SERVER_MARKER_RE =
  /\[(?:LIVE_LESSON_CONTEXT|LIVE_DEBRIEF_CONTEXT|SHOW_ANOTHER_WAY(?:_CAP_REACHED)?|VERIFIED_CURRENT_TURN_TOOL_CONTEXT|FINAL_RESPONSE_ONLY|COMPACTION_SUMMARY[^\]]*)\]/gi;

export function escapeClosingTag(text: string, tagName: string): string {
  const re = new RegExp(`</\\s*${tagName}\\s*>`, 'gi');
  return text.replace(re, `&lt;/${tagName}&gt;`);
}

export function sanitizeUntrustedLearnerTextForPrompt(text: string): string {
  return escapeClosingTag(text, 'learner_message').replace(
    SPOOFED_SERVER_MARKER_RE,
    (match) => `(${match.slice(1, -1)})`
  );
}

export function wrapUntrustedLearnerTextForPrompt(text: string): string {
  return `<learner_message>\n${sanitizeUntrustedLearnerTextForPrompt(text)}\n</learner_message>`;
}

export function sanitizeSurfaceIdForPrompt(surfaceId: string): string {
  const cleaned = surfaceId.replace(/[\r\n\t\x00-\x1f\[\]<>"]/g, '').trim();
  return cleaned.slice(0, 80) || 'surface';
}

export function sanitizeSummarySnippet(text: string): string {
  const collapsed = text
    .replace(/[\r\n\t\x00-\x1f]+/g, ' ')
    .replace(/<\/?[a-z_][a-z0-9_-]*[^>]*>/gi, '')
    .replace(SPOOFED_SERVER_MARKER_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  return collapsed.length > 140 ? `${collapsed.slice(0, 137)}...` : collapsed;
}
