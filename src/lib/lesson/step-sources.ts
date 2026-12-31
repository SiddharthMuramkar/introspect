import type { CitationRecord, PersistedSurfaceDTO } from '@/lib/contracts';
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';

export interface StepSourcesPartition {
  visibleSources: CitationRecord[];
  foldedSources: CitationRecord[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizedDocKey(docSlug: string | undefined, docTitle: string | undefined): string {
  return (docSlug?.trim() || docTitle?.trim() || '').toLowerCase();
}

function hasCitationFields(state: Record<string, unknown>): boolean {
  return 'citations' in state || 'citationIndices' in state || 'grading' in state;
}

function extractSurfaceState(surface: PersistedSurfaceDTO): Record<string, unknown> {
  const direct = isRecord(surface.state) ? surface.state : undefined;
  if (direct && hasCitationFields(direct)) return direct;

  // A saved draft can hold only the learner's own fields, so look for the widget's
  // citations in the data it was created with.
  const cs = isRecord(surface.createSurfaceMessage?.createSurface)
    ? surface.createSurfaceMessage.createSurface
    : undefined;
  const dataModel = isRecord(cs?.dataModel) ? cs.dataModel : {};
  const firstKey = Object.keys(dataModel)[0];
  const created = firstKey && isRecord(dataModel[firstKey]) ? dataModel[firstKey] : undefined;
  if (created && hasCitationFields(created)) return created;
  return direct ?? created ?? {};
}

function extractRawSurfaceCitations(surface: PersistedSurfaceDTO): unknown[] {
  const state = extractSurfaceState(surface);
  const raw: unknown[] = [];
  if (Array.isArray(state.citations)) {
    raw.push(...state.citations);
  }
  if (Array.isArray(state.citationIndices)) {
    raw.push(...state.citationIndices);
  }
  if (isRecord(state.grading) && Array.isArray(state.grading.citationIndices)) {
    raw.push(...state.grading.citationIndices);
  }
  return raw;
}

function parsePositiveIndex(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function buildFallbackCitationRecord(entry: Record<string, unknown>): CitationRecord | null {
  const rawUrl = typeof entry.citationUrl === 'string' ? entry.citationUrl.trim() : '';
  if (!rawUrl || !isAllowedOfficialUrl(rawUrl)) return null;

  const docSlug = typeof entry.docSlug === 'string' ? entry.docSlug.trim() : '';
  const docTitle = typeof entry.docTitle === 'string' ? entry.docTitle.trim() : '';
  if (!docSlug && !docTitle) return null;

  const index = parsePositiveIndex(entry.index) ?? 0;
  const effectiveSlug = docSlug || docTitle;
  const effectiveTitle = docTitle || docSlug;

  return {
    index,
    chunkId:
      typeof entry.chunkId === 'string' && entry.chunkId.trim()
        ? entry.chunkId.trim()
        : `${effectiveSlug}#${index}`,
    docSlug: effectiveSlug,
    sectionKey:
      typeof entry.sectionKey === 'string' && entry.sectionKey.trim()
        ? entry.sectionKey.trim()
        : effectiveSlug,
    docTitle: effectiveTitle,
    headingPath:
      typeof entry.headingPath === 'string' && entry.headingPath.trim()
        ? entry.headingPath.trim()
        : effectiveTitle,
    citationUrl: rawUrl,
    scopeStatus:
      typeof entry.scopeStatus === 'string' && entry.scopeStatus.trim()
        ? entry.scopeStatus.trim()
        : 'in_scope',
    excerpt: typeof entry.excerpt === 'string' ? entry.excerpt : '',
    sourceStage: entry.sourceStage === 'search_docs' ? 'search_docs' : 'preload',
  };
}

/**
 * Partitions verified lesson citations into sources cited by the current step's
 * widgets (`visibleSources`) and remaining lesson sources (`foldedSources`).
 *
 * When `stepSources` is supplied (non-home Shared Lesson copies), ONLY records from
 * `stepSources` may appear in `visibleSources` / `foldedSources`: persisted Home integer
 * indices on `stepSurfaces` are resolved through `citations` to `(docSlug, docTitle)` and
 * matched against `stepSources` without numeric index collisions (and Home-only docs from
 * `citations` are never included).
 *
 * When the current step's widgets cite no matching documents, falls back to
 * showing all unique sources in `visibleSources` with an empty `foldedSources` list.
 */
export function partitionStepSources(
  citations: ReadonlyArray<CitationRecord>,
  stepSurfaces: ReadonlyArray<PersistedSurfaceDTO>,
  stepSources?: ReadonlyArray<CitationRecord>
): StepSourcesPartition {
  if (stepSources !== undefined) {
    const sessionCitationByIndex = new Map<number, CitationRecord>();
    for (const c of citations) {
      if (!sessionCitationByIndex.has(c.index)) {
        sessionCitationByIndex.set(c.index, c);
      }
    }

    const allowedByDocSlug = new Map<string, CitationRecord>();
    const allowedByDocTitle = new Map<string, CitationRecord>();
    const eligibleStepSources: CitationRecord[] = [];

    for (const source of stepSources) {
      const slugKey = source.docSlug.trim().toLowerCase();
      const titleKey = source.docTitle.trim().toLowerCase();
      if (!slugKey && !titleKey) continue;
      eligibleStepSources.push(source);
      if (slugKey && !allowedByDocSlug.has(slugKey)) {
        allowedByDocSlug.set(slugKey, source);
      }
      if (titleKey && !allowedByDocTitle.has(titleKey)) {
        allowedByDocTitle.set(titleKey, source);
      }
    }

    const matchAllowedByDoc = (
      docSlug: string | undefined,
      docTitle: string | undefined
    ): CitationRecord | undefined => {
      const slugKey = docSlug?.trim().toLowerCase() ?? '';
      if (slugKey && allowedByDocSlug.has(slugKey)) {
        return allowedByDocSlug.get(slugKey);
      }
      const titleKey = docTitle?.trim().toLowerCase() ?? '';
      if (titleKey && allowedByDocTitle.has(titleKey)) {
        return allowedByDocTitle.get(titleKey);
      }
      return undefined;
    };

    const seenDocs = new Set<string>();
    const widgetSources: CitationRecord[] = [];
    const addUnique = (target: CitationRecord[], citation: CitationRecord) => {
      const key = normalizedDocKey(citation.docSlug, citation.docTitle);
      if (!key || seenDocs.has(key)) return;
      seenDocs.add(key);
      target.push(citation);
    };

    for (const surface of stepSurfaces) {
      for (const entry of extractRawSurfaceCitations(surface)) {
        const idx = parsePositiveIndex(entry);
        if (idx !== null) {
          const homeCitation = sessionCitationByIndex.get(idx);
          if (!homeCitation) continue;
          const matched = matchAllowedByDoc(homeCitation.docSlug, homeCitation.docTitle);
          if (matched) addUnique(widgetSources, matched);
          continue;
        }

        if (typeof entry === 'string') {
          const key = entry.trim().toLowerCase();
          const matched = allowedByDocSlug.get(key) ?? allowedByDocTitle.get(key);
          if (matched) addUnique(widgetSources, matched);
          continue;
        }

        if (isRecord(entry)) {
          const entryIdx = parsePositiveIndex(entry.index);
          if (entryIdx !== null) {
            const homeCitation = sessionCitationByIndex.get(entryIdx);
            if (homeCitation) {
              const matched = matchAllowedByDoc(homeCitation.docSlug, homeCitation.docTitle);
              if (matched) {
                addUnique(widgetSources, matched);
                continue;
              }
            }
          }

          const matched = matchAllowedByDoc(
            typeof entry.docSlug === 'string' ? entry.docSlug : undefined,
            typeof entry.docTitle === 'string' ? entry.docTitle : undefined
          );
          if (matched) {
            addUnique(widgetSources, matched);
          }
        }
      }
    }

    const otherSources: CitationRecord[] = [];
    for (const source of eligibleStepSources) {
      addUnique(otherSources, source);
    }

    if (widgetSources.length === 0) {
      return {
        visibleSources: otherSources,
        foldedSources: [],
      };
    }

    return {
      visibleSources: widgetSources,
      foldedSources: otherSources,
    };
  }

  const verified = citations.filter(
    (c) => c.sourceStage !== 'step_source' && isAllowedOfficialUrl(c.citationUrl)
  );

  const byIndex = new Map<number, CitationRecord>();
  const byDocSlug = new Map<string, CitationRecord>();
  const byDocTitle = new Map<string, CitationRecord>();

  for (const c of verified) {
    if (!byIndex.has(c.index)) {
      byIndex.set(c.index, c);
    }
    const slugKey = c.docSlug.trim().toLowerCase();
    if (slugKey && !byDocSlug.has(slugKey)) {
      byDocSlug.set(slugKey, c);
    }
    const titleKey = c.docTitle.trim().toLowerCase();
    if (titleKey && !byDocTitle.has(titleKey)) {
      byDocTitle.set(titleKey, c);
    }
  }

  const seenDocs = new Set<string>();
  const widgetSources: CitationRecord[] = [];

  const addUnique = (target: CitationRecord[], citation: CitationRecord) => {
    const key = normalizedDocKey(citation.docSlug, citation.docTitle);
    if (!key || seenDocs.has(key)) return;
    seenDocs.add(key);
    target.push(citation);
  };

  for (const surface of stepSurfaces) {
    for (const entry of extractRawSurfaceCitations(surface)) {
      const idx = parsePositiveIndex(entry);
      if (idx !== null) {
        const matched = byIndex.get(idx);
        if (matched) addUnique(widgetSources, matched);
        continue;
      }

      if (typeof entry === 'string') {
        const key = entry.trim().toLowerCase();
        const matched = byDocSlug.get(key) ?? byDocTitle.get(key);
        if (matched) addUnique(widgetSources, matched);
        continue;
      }

      if (isRecord(entry)) {
        const entryIdx = parsePositiveIndex(entry.index);
        const byIdxMatch = entryIdx !== null ? byIndex.get(entryIdx) : undefined;
        if (byIdxMatch) {
          addUnique(widgetSources, byIdxMatch);
          continue;
        }

        const slugKey =
          typeof entry.docSlug === 'string' ? entry.docSlug.trim().toLowerCase() : '';
        const bySlugMatch = slugKey ? byDocSlug.get(slugKey) : undefined;
        if (bySlugMatch) {
          addUnique(widgetSources, bySlugMatch);
          continue;
        }

        const titleKey =
          typeof entry.docTitle === 'string' ? entry.docTitle.trim().toLowerCase() : '';
        const byTitleMatch = titleKey ? byDocTitle.get(titleKey) : undefined;
        if (byTitleMatch) {
          addUnique(widgetSources, byTitleMatch);
          continue;
        }

        const fallback = buildFallbackCitationRecord(entry);
        if (fallback) {
          addUnique(widgetSources, fallback);
        }
      }
    }
  }

  const otherSources: CitationRecord[] = [];
  for (const c of verified) {
    addUnique(otherSources, c);
  }

  if (widgetSources.length === 0) {
    return {
      visibleSources: otherSources,
      foldedSources: [],
    };
  }

  return {
    visibleSources: widgetSources,
    foldedSources: otherSources,
  };
}
