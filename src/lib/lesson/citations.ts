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

const URL_SCHEMES = ['http://', 'https://'];

/**
 * Remove model-authored URLs before any bytes reach the learner. Citation
 * handles are rendered from the separate, server-verified citation records.
 */
export function createTutorProseUrlFilter() {
  let schemePrefix = '';
  let skippingUrl = false;

  return {
    write(delta: string): string {
      let remaining = schemePrefix + delta;
      let output = '';
      schemePrefix = '';

      while (remaining.length > 0) {
        if (skippingUrl) {
          const end = remaining.search(/[\s)>\[\]`"']/);
          if (end < 0) return output;
          remaining = remaining.slice(end);
          skippingUrl = false;
        }

        const scheme = /https?:\/\//i.exec(remaining);
        if (scheme) {
          output += remaining.slice(0, scheme.index) + '[unverified link removed]';
          remaining = remaining.slice(scheme.index + scheme[0].length);
          skippingUrl = true;
          continue;
        }

        // An SSE delta can end in the middle of a scheme. Keep only the
        // possible prefix and forward the rest immediately.
        const lower = remaining.toLowerCase();
        for (let length = Math.min(lower.length, 7); length > 0; length--) {
          if (URL_SCHEMES.some((candidate) => candidate.startsWith(lower.slice(-length)))) {
            schemePrefix = remaining.slice(-length);
            return output + remaining.slice(0, -length);
          }
        }
        return output + remaining;
      }
      return output;
    },
    finish(): string {
      const suffix = schemePrefix;
      schemePrefix = '';
      skippingUrl = false;
      return suffix;
    },
  };
}
