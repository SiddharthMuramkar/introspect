import {
  getExamContract,
  listRegisteredExamContracts,
  type ExamContract,
} from '@/lib/content/exam-contracts';
import {
  getExamRegistryEntry,
  normalizeExamCode,
  type ExamCode,
} from '@/lib/content/exam-registry';

export type PromptExamInput =
  | ExamContract
  | {
      readonly examCode: ExamCode | string;
      readonly contract?: ExamContract | null;
      readonly guideVersion?: string | null;
      readonly fullName?: string | null;
      readonly blueprintLabel?: string | null;
    };

export interface ResolvedPromptExamMeta {
  readonly examCode: ExamCode;
  readonly isCcarF: boolean;
  readonly contract: ExamContract | null;
  readonly fullName: string;
  readonly blueprintLabel: string;
  readonly uppercaseCode: string;
}

export type SkillTitlesLookup =
  | ReadonlyMap<string, string>
  | Readonly<Record<string, string>>;

function isExamContract(value: PromptExamInput): value is ExamContract {
  return (
    'examDomains' in value &&
    Array.isArray(value.examDomains) &&
    'taskStatements' in value &&
    Array.isArray(value.taskStatements) &&
    'mockShape' in value
  );
}

export function getExamUppercaseCode(examCode: ExamCode): string {
  return examCode === 'ccar-f' ? 'CCA-F' : examCode.toUpperCase();
}

/**
 * Resolves exam identity metadata for system prompt builders.
 * Omitted / null input defaults to Architect Foundations (`ccar-f`) so existing
 * `ccar-f` callers and #203 pinned baselines stay 100% byte-identical.
 */
export function resolvePromptExamMeta(
  exam?: PromptExamInput | null
): ResolvedPromptExamMeta {
  if (!exam) {
    return {
      examCode: 'ccar-f',
      isCcarF: true,
      contract: null,
      fullName: 'Claude Certified Architect – Foundations',
      blueprintLabel: 'CCAR-F v1.2',
      uppercaseCode: 'CCA-F',
    };
  }

  if (isExamContract(exam)) {
    const examCode = normalizeExamCode(exam.examCode);
    return {
      examCode,
      isCcarF: examCode === 'ccar-f',
      contract: exam,
      fullName: exam.fullName,
      blueprintLabel: exam.blueprintLabel,
      uppercaseCode: getExamUppercaseCode(examCode),
    };
  }

  const examCode = normalizeExamCode(exam.examCode);
  let contract: ExamContract | null = exam.contract ?? null;
  if (!contract && typeof exam.guideVersion === 'string' && exam.guideVersion.trim().length > 0) {
    try {
      contract = getExamContract(examCode, exam.guideVersion.trim());
    } catch {
      contract = null;
    }
  }
  if (!contract) {
    contract = listRegisteredExamContracts().find((c) => c.examCode === examCode) ?? null;
  }

  const registryEntry = getExamRegistryEntry(examCode);
  const fullName =
    contract?.fullName ??
    (typeof exam.fullName === 'string' && exam.fullName.trim().length > 0
      ? exam.fullName.trim()
      : registryEntry.fullName);
  const blueprintLabel =
    contract?.blueprintLabel ??
    (typeof exam.blueprintLabel === 'string' && exam.blueprintLabel.trim().length > 0
      ? exam.blueprintLabel.trim()
      : typeof exam.guideVersion === 'string' && exam.guideVersion.trim().length > 0
        ? `${examCode.toUpperCase()} v${exam.guideVersion.trim()}`
        : examCode.toUpperCase());

  return {
    examCode,
    isCcarF: examCode === 'ccar-f',
    contract,
    fullName,
    blueprintLabel,
    uppercaseCode: getExamUppercaseCode(examCode),
  };
}

export function formatExamHeaderLine(exam: PromptExamInput): string {
  const meta = resolvePromptExamMeta(exam);
  return `Exam: ${meta.fullName} (${meta.blueprintLabel})`;
}

export function formatExamDomainsLine(exam: PromptExamInput): string {
  const meta = resolvePromptExamMeta(exam);
  if (!meta.contract || meta.contract.examDomains.length === 0) {
    return '';
  }
  const ordered = [...meta.contract.examDomains].sort(
    (a, b) => a.displayOrder - b.displayOrder || a.domainId.localeCompare(b.domainId)
  );
  return `Exam Domains: ${ordered.map((d) => `${d.title} (${d.weightPercent}%)`).join('; ')}`;
}

function lookupSkillTitle(
  skillId: string,
  skillTitlesById: SkillTitlesLookup | null | undefined
): string | null {
  if (!skillTitlesById) return null;
  const raw =
    skillTitlesById instanceof Map
      ? skillTitlesById.get(skillId)
      : (skillTitlesById as Readonly<Record<string, string>>)[skillId];
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
}

/**
 * Resolves a skill / Task Statement ID to its official guide skill name (`task_statements.title`).
 * NEVER falls back to returning a raw prefixed ID.
 */
export function resolveOfficialSkillTitle(
  skillId: string | null | undefined,
  options?: {
    exam?: PromptExamInput | null;
    skillTitlesById?: SkillTitlesLookup | null;
  }
): string | null {
  const trimmedId = typeof skillId === 'string' ? skillId.trim() : '';
  if (!trimmedId) return null;

  const explicit = lookupSkillTitle(trimmedId, options?.skillTitlesById);
  if (explicit) return explicit;

  const meta = resolvePromptExamMeta(options?.exam);
  const fromContract = meta.contract?.taskStatements
    .find((ts) => ts.taskStatementId === trimmedId)
    ?.title?.trim();
  return fromContract && fromContract.length > 0 ? fromContract : null;
}

/**
 * Maps an ordered list of skill / Task Statement IDs to deduplicated official guide skill names.
 * Unmapped IDs are omitted rather than leaking raw prefixed IDs.
 */
export function resolveOfficialSkillNames(
  skillIds: readonly string[],
  options?: {
    exam?: PromptExamInput | null;
    skillTitlesById?: SkillTitlesLookup | null;
  }
): string[] {
  const seen = new Set<string>();
  const titles: string[] = [];
  for (const rawId of skillIds) {
    const title = resolveOfficialSkillTitle(rawId, options);
    if (title && !seen.has(title)) {
      seen.add(title);
      titles.push(title);
    }
  }
  return titles;
}

/**
 * Exact shared-chat exam-naming instruction appended to the Tutor system prompt iff 2+ open
 * Courses share the Lesson (#212).
 */
export function formatSharedChatExamNamingSentence(examName: string): string {
  return `This chat is shared with another exam's course. When you say that something is or isn't on the exam, name the exam: ${examName.trim()}.`;
}
