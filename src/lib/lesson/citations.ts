import crypto from 'node:crypto';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import {
  EXAM_GUIDE_V1_2_PDF_URL,
  isAllowedOfficialUrl,
} from './official-urls';

export { EXAM_GUIDE_V1_2_PDF_URL, isAllowedOfficialUrl };

export function computeChunkSha256(chunkText: string): string {
  return crypto.createHash('sha256').update(chunkText, 'utf8').digest('hex');
}

export function makeSafeExcerpt(chunkText: string, maxLength = 380): string {
  const collapsed = chunkText.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLength) return collapsed;
  return `${collapsed.slice(0, maxLength - 3).trimEnd()}...`;
}

export function filterAllowedChunks(chunks: RetrievedChunk[]): RetrievedChunk[] {
  return chunks.filter((chunk) => isAllowedOfficialUrl(chunk.citationUrl));
}

export interface CitationAuditResult {
  rawUrlCount: number;
  rawUrlsFound: string[];
  unallowlistedUrlsFound: string[];
  citedIndices: number[];
  invalidCitationIndices: number[];
}

export function auditTutorProseCitations(
  text: string,
  validIndices: Set<number>
): CitationAuditResult {
  const rawUrls = text.match(/https?:\/\/[^\s)>\]]+/gi) ?? [];
  const unallowlistedUrls = rawUrls.filter((u) => !isAllowedOfficialUrl(u));
  const citedSet = new Set<number>();
  const invalidSet = new Set<number>();
  const regex = /\[(\d{1,3})\]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const num = Number(match[1]);
    if (Number.isInteger(num) && num > 0) {
      citedSet.add(num);
      if (!validIndices.has(num)) {
        invalidSet.add(num);
      }
    }
  }
  return {
    rawUrlCount: rawUrls.length,
    rawUrlsFound: rawUrls.slice(0, 10),
    unallowlistedUrlsFound: unallowlistedUrls.slice(0, 10),
    citedIndices: [...citedSet].sort((a, b) => a - b),
    invalidCitationIndices: [...invalidSet].sort((a, b) => a - b),
  };
}

/**
 * Strips raw external URLs (and markdown link URLs) from untrusted model prose
 * outside fenced code blocks so learners only ever follow server-verified [n] handles.
 */
export function stripRawUrlsFromProse(text: string): string {
  const segments = text.split(/(```[\s\S]*?```)/g);
  return segments
    .map((segment) => {
      if (segment.startsWith('```')) return segment;
      // Convert markdown links [label](https://...) to plain untrusted label text
      let cleaned = segment.replace(/\[([^\]]+)\]\(\s*(?:https?:\/\/|javascript:)[^)]+\)/gi, '$1');
      // Strip bare raw http(s):// URLs
      cleaned = cleaned.replace(/https?:\/\/[^\s)>\]]+/gi, '[unverified link removed]');
      return cleaned;
    })
    .join('');
}
