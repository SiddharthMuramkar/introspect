import {
  getDefaultCcarFContract,
  getExamContract,
  type ExamContract,
} from '@/lib/content/exam-contracts';
import type { ExamCode } from '@/lib/content/exam-registry';
import {
  isGuideOfficialUrl,
  isGuideSectionKey,
} from '@/lib/content/shared-lessons';
import type {
  CitationRecord,
  PersistedSurfaceDTO,
  RpcResponse,
} from '@/lib/contracts';
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';

/**
 * Projection-time non-home Shared Lesson widget & citation sanitizer (#207 Comment 1 §5).
 *
 * SERVER-ONLY MODULE: Do NOT import at runtime from any `'use client'` file or shared
 * browser helper (enforced by `tests/content/client-contract-import-guard.test.ts`).
 *
 * All stripping and citation filtering run strictly at response/render projection time
 * (`buildProductionSessionStateResponse`, Lesson progress responses, A2UI `RpcResponse`,
 * and Tutor surface summaries in `#212`) — NEVER mutating persisted `surfaces.state_json`,
 * `createSurfaceMessage`, `submissions.response_json`, or `tutor_session_citations`.
 */

export const CONFIG_INSPECTOR_CCAF_RULE_PHRASE =
  'Explain the CCA-F rule without overwriting my file edits.' as const;

export const CONFIG_INSPECTOR_GENERIC_RULE_PHRASE =
  'Explain the rule without overwriting my file edits.' as const;

const OBJECTIVE_IDS_PATTERN = String.raw`\d+\.\d+(?:\s*(?:,\s*and\s*|&\s*|,\s*|\band\s+)\d+\.\d+)*`;

// Parenthetical "(Exam objective 1.1)", "(Exam objectives 2.1 & 2.3)", "(Exam objectives 5.1, 5.4)", etc.
const PAREN_EXAM_OBJECTIVE_RE = new RegExp(
  String.raw`\s*\(\s*Exam\s+objectives?\s+${OBJECTIVE_IDS_PATTERN}\s*\)`,
  'gi'
);

// Dash-prefixed suffix " — Exam objective 1.4" / " - Exam objective 1.5" (inside or outside parens)
const DASH_EXAM_OBJECTIVE_RE = new RegExp(
  String.raw`\s*[—–-]\s*Exam\s+objectives?\s+${OBJECTIVE_IDS_PATTERN}`,
  'gi'
);

// Leading prefix "Exam objective 1.1 trap:", "Exam objective 4.3 & 4.4:", "Exam objective 1.4:"
const LEADING_EXAM_OBJECTIVE_PREFIX_RE = new RegExp(
  String.raw`^\s*Exam\s+objectives?\s+${OBJECTIVE_IDS_PATTERN}(?:\s+trap)?\s*:\s*`,
  'i'
);

/**
 * Strips singular, plural, and compound `"Exam objective(s) ..."` parentheticals, dash suffixes,
 * and leading prefixes (re-capitalizing the remaining leading sentence cleanly) across all 5
 * SimulationLab archetypes and Tutor surface summaries (#212).
 */
export function stripExamObjectiveText(text: string): string {
  if (!text) return text;
  let out = text;
  out = out.replace(PAREN_EXAM_OBJECTIVE_RE, '');
  out = out.replace(DASH_EXAM_OBJECTIVE_RE, '');

  const prefixMatch = LEADING_EXAM_OBJECTIVE_PREFIX_RE.exec(out);
  if (prefixMatch) {
    out = out.slice(prefixMatch[0].length);
    if (out.length > 0 && /^[a-z]/.test(out)) {
      out = out[0].toUpperCase() + out.slice(1);
    }
  }

  out = out
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ +([.,:;?!)])/g, '$1')
    .trim();
  return out;
}

/**
 * Replaces the Architect-specific ConfigInspector Tutor-prompt phrase with exam-neutral copy
 * when viewing a Shared Lesson outside its Home Course.
 */
export function replaceConfigInspectorHomeExamCopy(text: string): string {
  if (!text) return text;
  return text.replaceAll(
    CONFIG_INSPECTOR_CCAF_RULE_PHRASE,
    CONFIG_INSPECTOR_GENERIC_RULE_PHRASE
  );
}

/**
 * Reusable text sanitizer for Tutor surface summaries (#212) on non-home Shared Lessons.
 */
export function projectSurfaceSummaryTextForSharedLesson(text: string): string {
  return replaceConfigInspectorHomeExamCopy(stripExamObjectiveText(text));
}

export interface AddressExamCitationPolicy {
  readonly addressExamCode: ExamCode;
  readonly homeExamCode: ExamCode;
  readonly allowedDocSlugs?: ReadonlySet<string>;
  readonly addressGuideDocSlug?: string;
  readonly addressGuideUrl?: string;
  readonly homeGuideDocSlug?: string;
  readonly homeGuideUrl?: string;
  readonly excludedUrlSubtreeRules?: ReadonlyArray<{ readonly pattern: RegExp }>;
}

function resolveGuideMetaForExam(
  examCode: ExamCode,
  explicitContract?: ExamContract | null
): { docSlug?: string; url?: string } {
  if (explicitContract) {
    return {
      docSlug: explicitContract.guide.docSlug,
      url: explicitContract.guide.url,
    };
  }
  if (examCode === 'ccar-f') {
    const c = getDefaultCcarFContract();
    return { docSlug: c.guide.docSlug, url: c.guide.url };
  }
  if (examCode === 'demo-f') {
    try {
      const c = getExamContract('demo-f', '1.0');
      return { docSlug: c.guide.docSlug, url: c.guide.url };
    } catch {
      return {};
    }
  }
  return {};
}

export function buildAddressExamCitationPolicy(params: {
  addressExamCode: ExamCode;
  homeExamCode: ExamCode;
  addressContract?: ExamContract | null;
  homeContract?: ExamContract | null;
}): AddressExamCitationPolicy {
  const addressGuide = resolveGuideMetaForExam(
    params.addressExamCode,
    params.addressContract
  );
  const homeGuide = resolveGuideMetaForExam(
    params.homeExamCode,
    params.homeContract
  );
  return {
    addressExamCode: params.addressExamCode,
    homeExamCode: params.homeExamCode,
    ...(params.addressContract
      ? {
          allowedDocSlugs: new Set(params.addressContract.allowedDocSlugs),
          excludedUrlSubtreeRules:
            params.addressContract.offLimitsPolicy.excludedUrlSubtreeRules,
        }
      : {}),
    ...(addressGuide.docSlug ? { addressGuideDocSlug: addressGuide.docSlug } : {}),
    ...(addressGuide.url ? { addressGuideUrl: addressGuide.url } : {}),
    ...(homeGuide.docSlug ? { homeGuideDocSlug: homeGuide.docSlug } : {}),
    ...(homeGuide.url ? { homeGuideUrl: homeGuide.url } : {}),
  };
}

function matchesExcludedSubtreeRules(
  rawUrl: string,
  docSlug: string,
  rules: ReadonlyArray<{ readonly pattern: RegExp }> | undefined
): boolean {
  if (!rules || rules.length === 0) return false;
  let pathToCheck = rawUrl;
  try {
    pathToCheck = new URL(rawUrl.trim()).pathname;
  } catch {
    pathToCheck = rawUrl;
  }
  return rules.some((rule) => rule.pattern.test(pathToCheck) || rule.pattern.test(docSlug));
}

/**
 * Determines whether a citation document is permitted on the address exam (filtering out
 * Home-only docs such as Home's `guideDocSlug`, docs absent from `addressContract.allowedDocSlugs`,
 * and disallowed or excluded-subtree URLs).
 */
export function isCitationAllowedForAddressExam(
  citation: Pick<CitationRecord, 'docSlug' | 'sectionKey' | 'citationUrl'>,
  policy: AddressExamCitationPolicy
): boolean {
  const docSlug = citation.docSlug.trim();
  const sectionKey = citation.sectionKey.trim();
  const citationUrl = citation.citationUrl.trim();
  if (!docSlug && !citationUrl) return false;

  // Always block Home exam's guide when address exam differs.
  if (
    policy.homeGuideDocSlug &&
    policy.homeGuideDocSlug !== policy.addressGuideDocSlug
  ) {
    if (
      docSlug === policy.homeGuideDocSlug ||
      isGuideSectionKey(sectionKey, policy.homeGuideDocSlug) ||
      isGuideSectionKey(docSlug, policy.homeGuideDocSlug)
    ) {
      return false;
    }
  }
  if (
    policy.homeGuideUrl &&
    policy.homeGuideUrl !== policy.addressGuideUrl &&
    isGuideOfficialUrl(citationUrl, policy.homeGuideUrl)
  ) {
    return false;
  }

  // Enforce address exam's allowedDocSlugs when contract is known.
  if (policy.allowedDocSlugs && policy.allowedDocSlugs.size > 0) {
    if (!policy.allowedDocSlugs.has(docSlug)) {
      return false;
    }
  }

  if (matchesExcludedSubtreeRules(citationUrl, docSlug, policy.excludedUrlSubtreeRules)) {
    return false;
  }

  // Permit the address exam's own registered exam guide URL (even before #211 widens client allowlist).
  if (
    policy.addressGuideUrl &&
    isGuideOfficialUrl(citationUrl, policy.addressGuideUrl)
  ) {
    return true;
  }

  return isAllowedOfficialUrl(citationUrl, { includeExamScopedRules: false });
}

export function filterAllowedCitationsForAddressExam(
  citations: readonly CitationRecord[],
  policy: AddressExamCitationPolicy
): CitationRecord[] {
  return citations.filter((c) => isCitationAllowedForAddressExam(c, policy));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsePositiveIndex(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function buildAllowedIndexLookup(
  sessionCitations: readonly CitationRecord[] | undefined,
  policy: AddressExamCitationPolicy | undefined
): {
  allowedIndices: ReadonlySet<number>;
  citationByIndex: ReadonlyMap<number, CitationRecord>;
} | null {
  if (!sessionCitations || !policy) return null;
  const allowedIndices = new Set<number>();
  const citationByIndex = new Map<number, CitationRecord>();
  for (const c of sessionCitations) {
    if (!citationByIndex.has(c.index)) {
      citationByIndex.set(c.index, c);
    }
    if (isCitationAllowedForAddressExam(c, policy)) {
      allowedIndices.add(c.index);
    }
  }
  return { allowedIndices, citationByIndex };
}

function filterCitationIndexArray(
  raw: unknown,
  allowedIndices: ReadonlySet<number>
): number[] | unknown {
  if (!Array.isArray(raw)) return raw;
  return raw.filter((entry) => {
    const idx = parsePositiveIndex(entry);
    return idx !== null && allowedIndices.has(idx);
  });
}

function filterStateCitationsArray(
  raw: unknown,
  lookup: {
    allowedIndices: ReadonlySet<number>;
    citationByIndex: ReadonlyMap<number, CitationRecord>;
  },
  policy: AddressExamCitationPolicy
): unknown {
  if (!Array.isArray(raw)) return raw;
  return raw.filter((entry) => {
    const idx = parsePositiveIndex(entry);
    if (idx !== null) {
      return lookup.allowedIndices.has(idx);
    }
    if (typeof entry === 'string') {
      const slug = entry.trim();
      if (!slug) return false;
      if (
        policy.homeGuideDocSlug &&
        policy.homeGuideDocSlug !== policy.addressGuideDocSlug &&
        isGuideSectionKey(slug, policy.homeGuideDocSlug)
      ) {
        return false;
      }
      if (policy.allowedDocSlugs && policy.allowedDocSlugs.size > 0) {
        const docSlug = slug.includes('#') ? slug.slice(0, slug.indexOf('#')) : slug;
        return policy.allowedDocSlugs.has(docSlug);
      }
      return true;
    }
    if (isRecord(entry)) {
      const entryIdx = parsePositiveIndex(entry.index);
      if (entryIdx !== null && lookup.citationByIndex.has(entryIdx)) {
        return lookup.allowedIndices.has(entryIdx);
      }
      const docSlug = typeof entry.docSlug === 'string' ? entry.docSlug : '';
      const sectionKey = typeof entry.sectionKey === 'string' ? entry.sectionKey : docSlug;
      const citationUrl = typeof entry.citationUrl === 'string' ? entry.citationUrl : '';
      return isCitationAllowedForAddressExam({ docSlug, sectionKey, citationUrl }, policy);
    }
    return false;
  });
}

/**
 * Non-mutating projection for a `SimulationMachineState`-shaped object: strips
 * `"Exam objective(s) ..."` prefixes and parentheticals from `trace[].detail`.
 */
export function projectSimulationMachineForSharedLesson<T>(machine: T): T {
  if (!isRecord(machine)) return machine;
  if (!Array.isArray(machine.trace)) return machine;
  const nextTrace = machine.trace.map((entry) => {
    if (!isRecord(entry) || typeof entry.detail !== 'string') return entry;
    const stripped = stripExamObjectiveText(entry.detail);
    return stripped === entry.detail ? entry : { ...entry, detail: stripped };
  });
  return { ...machine, trace: nextTrace } as T;
}

/**
 * Non-mutating projection for a `SimulationRunResult` (`lastRun`) object: strips
 * `"Exam objective(s) ..."` from `failedChecks[]` and `steps[].detail`.
 */
export function projectSimulationLastRunForSharedLesson<T>(lastRun: T): T {
  if (!isRecord(lastRun)) return lastRun;
  let changed = false;
  const next: Record<string, unknown> = { ...lastRun };

  if (Array.isArray(lastRun.failedChecks)) {
    const nextFailed = lastRun.failedChecks.map((check) =>
      typeof check === 'string' ? stripExamObjectiveText(check) : check
    );
    next.failedChecks = nextFailed;
    changed = true;
  }

  if (Array.isArray(lastRun.steps)) {
    const nextSteps = lastRun.steps.map((step) => {
      if (!isRecord(step) || typeof step.detail !== 'string') return step;
      const stripped = stripExamObjectiveText(step.detail);
      return stripped === step.detail ? step : { ...step, detail: stripped };
    });
    next.steps = nextSteps;
    changed = true;
  }

  return (changed ? next : lastRun) as T;
}

function projectSimulationSlice(
  slice: Record<string, unknown>,
  citationLookup: ReturnType<typeof buildAllowedIndexLookup>,
  policy?: AddressExamCitationPolicy
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...slice };

  if (typeof next.scenarioSummary === 'string') {
    next.scenarioSummary = stripExamObjectiveText(next.scenarioSummary);
  }
  if (isRecord(next.lastRun)) {
    next.lastRun = projectSimulationLastRunForSharedLesson(next.lastRun);
  }
  if (isRecord(next.machine)) {
    next.machine = projectSimulationMachineForSharedLesson(next.machine);
  }
  if (isRecord(next.machinesByBeat)) {
    const nextByBeat: Record<string, unknown> = {};
    for (const [beatId, machine] of Object.entries(next.machinesByBeat)) {
      nextByBeat[beatId] = projectSimulationMachineForSharedLesson(machine);
    }
    next.machinesByBeat = nextByBeat;
  }
  if (citationLookup && policy) {
    if ('citations' in next) {
      next.citations = filterStateCitationsArray(next.citations, citationLookup, policy);
    }
    if ('citationIndices' in next) {
      next.citationIndices = filterCitationIndexArray(
        next.citationIndices,
        citationLookup.allowedIndices
      );
    }
  }
  return next;
}

function projectConceptCheckSlice(
  slice: Record<string, unknown>,
  citationLookup: ReturnType<typeof buildAllowedIndexLookup>,
  policy?: AddressExamCitationPolicy
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...slice };

  if (typeof next.taskStatement === 'string') {
    next.taskStatement = '';
  }

  if (citationLookup && policy) {
    if ('citations' in next) {
      next.citations = filterStateCitationsArray(next.citations, citationLookup, policy);
    }
    if ('citationIndices' in next) {
      next.citationIndices = filterCitationIndexArray(
        next.citationIndices,
        citationLookup.allowedIndices
      );
    }
    for (const gradingKey of ['grading', 'result', 'lastResult'] as const) {
      const gradingObj = next[gradingKey];
      if (isRecord(gradingObj) && Array.isArray(gradingObj.citationIndices)) {
        next[gradingKey] = {
          ...gradingObj,
          citationIndices: filterCitationIndexArray(
            gradingObj.citationIndices,
            citationLookup.allowedIndices
          ),
        };
      }
    }
  }

  return next;
}

function projectConfigInspectorSlice(
  slice: Record<string, unknown>,
  citationLookup: ReturnType<typeof buildAllowedIndexLookup>,
  policy?: AddressExamCitationPolicy
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...slice };
  if (citationLookup && policy) {
    if ('citations' in next) {
      next.citations = filterStateCitationsArray(next.citations, citationLookup, policy);
    }
    if ('citationIndices' in next) {
      next.citationIndices = filterCitationIndexArray(
        next.citationIndices,
        citationLookup.allowedIndices
      );
    }
  }
  return next;
}

function projectGenericA2uiMessage(
  msg: Record<string, unknown>,
  widgetKind: PersistedSurfaceDTO['widgetKind'] | undefined,
  citationLookup: ReturnType<typeof buildAllowedIndexLookup>,
  policy?: AddressExamCitationPolicy
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...msg };

  if (isRecord(out.createSurface)) {
    const cs = { ...out.createSurface };

    if (Array.isArray(cs.components)) {
      cs.components = cs.components.map((comp) => {
        if (!isRecord(comp)) return comp;
        const compType = typeof comp.component === 'string' ? comp.component : '';
        if (
          widgetKind === 'concept_check' ||
          compType === 'ConceptCheck'
        ) {
          if (typeof comp.taskStatement === 'string' && comp.taskStatement !== '') {
            return { ...comp, taskStatement: '' };
          }
          return comp;
        }
        if (
          widgetKind === 'simulation_lab' ||
          compType === 'SimulationLab'
        ) {
          if (typeof comp.scenarioSummary === 'string') {
            const stripped = stripExamObjectiveText(comp.scenarioSummary);
            return stripped === comp.scenarioSummary
              ? comp
              : { ...comp, scenarioSummary: stripped };
          }
          return comp;
        }
        return comp;
      });
    }

    if (isRecord(cs.dataModel)) {
      const nextDataModel: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(cs.dataModel)) {
        if (!isRecord(val)) {
          nextDataModel[key] = val;
          continue;
        }
        if (widgetKind === 'simulation_lab' || key === 'simulation' || key === 'simulationLab') {
          nextDataModel[key] = projectSimulationSlice(val, citationLookup, policy);
        } else if (widgetKind === 'concept_check' || key === 'conceptCheck') {
          nextDataModel[key] = projectConceptCheckSlice(val, citationLookup, policy);
        } else if (widgetKind === 'config_inspector' || key === 'configInspector') {
          nextDataModel[key] = projectConfigInspectorSlice(val, citationLookup, policy);
        } else if (citationLookup && policy && ('citations' in val || 'citationIndices' in val)) {
          const copy = { ...val };
          if ('citations' in copy) {
            copy.citations = filterStateCitationsArray(copy.citations, citationLookup, policy);
          }
          if ('citationIndices' in copy) {
            copy.citationIndices = filterCitationIndexArray(
              copy.citationIndices,
              citationLookup.allowedIndices
            );
          }
          nextDataModel[key] = copy;
        } else {
          nextDataModel[key] = val;
        }
      }
      cs.dataModel = nextDataModel;
    }

    out.createSurface = cs;
  }

  if (isRecord(out.updateDataModel) && isRecord(out.updateDataModel.value)) {
    const val = out.updateDataModel.value;
    const pathStr = typeof out.updateDataModel.path === 'string' ? out.updateDataModel.path : '';
    let nextVal: Record<string, unknown> = val;
    if (widgetKind === 'simulation_lab' || pathStr.startsWith('/simulation')) {
      nextVal = projectSimulationSlice(val, citationLookup, policy);
    } else if (widgetKind === 'concept_check' || pathStr.startsWith('/conceptCheck')) {
      nextVal = projectConceptCheckSlice(val, citationLookup, policy);
    } else if (widgetKind === 'config_inspector' || pathStr.startsWith('/configInspector')) {
      nextVal = projectConfigInspectorSlice(val, citationLookup, policy);
    }
    out.updateDataModel = { ...out.updateDataModel, value: nextVal };
  }

  return out;
}

export interface SharedLessonSurfaceProjectionOptions {
  /** When `false`, returns the input surface / response completely unchanged. Defaults to `true`. */
  readonly isNonHomeCopy?: boolean;
  readonly policy?: AddressExamCitationPolicy;
  readonly sessionCitations?: readonly CitationRecord[];
}

/**
 * Projects a persisted surface DTO for a non-home Shared Lesson WITHOUT mutating the input
 * or any persisted DB rows (`surfaces.state_json`, `createSurfaceMessage`, or `citations`).
 */
export function projectSurfaceForSharedLesson(
  surface: PersistedSurfaceDTO,
  options: SharedLessonSurfaceProjectionOptions = {}
): PersistedSurfaceDTO {
  if (options.isNonHomeCopy === false) {
    return surface;
  }

  const cloned = structuredClone(surface);
  const citationLookup = buildAllowedIndexLookup(
    options.sessionCitations,
    options.policy
  );

  if (isRecord(cloned.createSurfaceMessage)) {
    cloned.createSurfaceMessage = projectGenericA2uiMessage(
      cloned.createSurfaceMessage,
      cloned.widgetKind,
      citationLookup,
      options.policy
    );
  }

  if (isRecord(cloned.state)) {
    if (cloned.widgetKind === 'simulation_lab') {
      cloned.state = projectSimulationSlice(
        cloned.state,
        citationLookup,
        options.policy
      );
    } else if (cloned.widgetKind === 'concept_check') {
      cloned.state = projectConceptCheckSlice(
        cloned.state,
        citationLookup,
        options.policy
      );
    } else if (cloned.widgetKind === 'config_inspector') {
      cloned.state = projectConfigInspectorSlice(
        cloned.state,
        citationLookup,
        options.policy
      );
    } else if (citationLookup && options.policy) {
      const nextState = { ...cloned.state };
      if ('citations' in nextState) {
        nextState.citations = filterStateCitationsArray(
          nextState.citations,
          citationLookup,
          options.policy
        );
      }
      if ('citationIndices' in nextState) {
        nextState.citationIndices = filterCitationIndexArray(
          nextState.citationIndices,
          citationLookup.allowedIndices
        );
      }
      cloned.state = nextState;
    }
  }

  return cloned;
}

export function projectSurfacesForSharedLesson(
  surfaces: readonly PersistedSurfaceDTO[],
  options: SharedLessonSurfaceProjectionOptions = {}
): PersistedSurfaceDTO[] {
  if (options.isNonHomeCopy === false) {
    return [...surfaces];
  }
  return surfaces.map((surface) => projectSurfaceForSharedLesson(surface, options));
}

/**
 * Projects an A2UI `RpcResponse` (`surface`, `result`, and any optional `a2uiMessages`)
 * for a non-home Shared Lesson WITHOUT mutating persisted DB records or the input object.
 */
export function projectRpcResponseForSharedLesson<
  TResponse extends RpcResponse & { a2uiMessages?: Array<Record<string, unknown>> },
>(
  response: TResponse,
  options: SharedLessonSurfaceProjectionOptions = {}
): TResponse {
  if (options.isNonHomeCopy === false) {
    return response;
  }

  const cloned = structuredClone(response);
  const citationLookup = buildAllowedIndexLookup(
    options.sessionCitations,
    options.policy
  );
  const widgetKind = cloned.surface?.widgetKind;

  if (cloned.surface) {
    cloned.surface = projectSurfaceForSharedLesson(cloned.surface, options);
  }

  if (isRecord(cloned.result)) {
    if (widgetKind === 'simulation_lab') {
      let nextResult = projectSimulationMachineForSharedLesson(cloned.result);
      if (isRecord(nextResult.lastRun)) {
        nextResult = {
          ...nextResult,
          lastRun: projectSimulationLastRunForSharedLesson(nextResult.lastRun),
        };
      }
      if (isRecord(nextResult.machinesByBeat)) {
        const nextByBeat: Record<string, unknown> = {};
        for (const [beatId, machine] of Object.entries(nextResult.machinesByBeat)) {
          nextByBeat[beatId] = projectSimulationMachineForSharedLesson(machine);
        }
        nextResult = { ...nextResult, machinesByBeat: nextByBeat };
      }
      if (Array.isArray(nextResult.failedChecks) || Array.isArray(nextResult.steps)) {
        nextResult = projectSimulationLastRunForSharedLesson(nextResult);
      }
      cloned.result = nextResult;
    } else if (widgetKind === 'concept_check') {
      if (citationLookup && Array.isArray(cloned.result.citationIndices)) {
        cloned.result = {
          ...cloned.result,
          citationIndices: filterCitationIndexArray(
            cloned.result.citationIndices,
            citationLookup.allowedIndices
          ),
        };
      }
    }
  }

  if (Array.isArray(cloned.a2uiMessages)) {
    cloned.a2uiMessages = cloned.a2uiMessages.map((msg) =>
      isRecord(msg)
        ? projectGenericA2uiMessage(msg, widgetKind, citationLookup, options.policy)
        : msg
    );
  }

  return cloned;
}
